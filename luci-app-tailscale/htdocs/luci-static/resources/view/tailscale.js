'use strict';
'require view';
'require form';
'require rpc';
'require ui';
'require uci';

const callGetStatus = rpc.declare({ object: 'tailscale', method: 'get_status' });
const callGetSettings = rpc.declare({ object: 'tailscale', method: 'get_settings' });
const callDoLogin = rpc.declare({ object: 'tailscale', method: 'do_login', params: ['form_data'] });
const callDoLogout = rpc.declare({ object: 'tailscale', method: 'do_logout' });
const callGetSubroutes = rpc.declare({ object: 'tailscale', method: 'get_subroutes' });
const callSetupFirewall = rpc.declare({ object: 'tailscale', method: 'setup_firewall' });

let map;

// 动态加载 tailscale 专属 CSS（卡片/表格/状态点样式）
function loadTailscaleCSS() {
	const link = document.createElement('link');
	link.rel = 'stylesheet';
	link.href = '/luci-static/resources/tailscale/style.css';
	if (!document.querySelector('link[href*="tailscale/style.css"]')) {
		document.head.appendChild(link);
	}
}

// 简约美观的中文界面配置
const generalConf = [
	[form.Flag, 'service_enabled', '启用 Tailscale 服务', '开机自动启动 Tailscale。取消勾选则停止服务并移除开机自启。', { rmempty: false }],
	[form.ListValue, 'fw_mode', '防火墙模式', '防火墙后端类型。修改后需重启服务才能生效。', { values: [['nftables', 'nftables（推荐）'], ['iptables', 'iptables']], rmempty: false }],
	[form.Flag, 'accept_routes', '接受子网路由', '接受其他节点广播的子网路由，实现站点互联。', { rmempty: false }],
	[form.Flag, 'advertise_exit_node', '作为出口节点', '允许其他节点通过本路由器访问外网。', { rmempty: false }],
	[form.Flag, 'exit_node_allow_lan_access', '出口节点允许 LAN 访问', '允许出口流量访问本地局域网。', { rmempty: false }],
	[form.Flag, 'runwebclient', 'Web 管理界面', '在 5252 端口提供 Tailscale 本地 Web 界面。', { rmempty: false }],
	[form.Flag, 'nosnat', '禁用路由 SNAT', '关闭子网流量的源地址转换（高级选项）。', { rmempty: false }],
	[form.Flag, 'shields_up', '防火墙保护', '屏蔽来自 Tailscale 网络的所有入站连接。', { rmempty: false }],
	[form.Flag, 'ssh', '启用 Tailscale SSH', '允许通过 Tailscale 直接 SSH 连接。', { rmempty: false }],
	[form.ListValue, 'dns_mode', 'DNS 模式', '控制 DNS 解析方式。', {
		values: [
			['disabled', '禁用（使用系统 DNS）'],
			['magicdns', 'MagicDNS（Tailscale 托管）'],
			['openwrt_forward', 'OpenWrt 转发（dnsmasq）']
		], rmempty: false
	}],
	[form.Flag, 'enable_relay', '中继服务器', '运行 DERP/中继服务，需要公网 IP。', { rmempty: false }]
];

const daemonConf = [
	[form.Flag, 'daemon_reduce_memory', '降低内存占用', '以少量性能为代价降低内存使用（GOGC=10）。', { rmempty: false }]
];

const derpMapUrl = 'https://controlplane.tailscale.com/derpmap/default';
let regionCodeMap = {};

function formatBytes(bytes) {
	const n = parseInt(bytes, 10);
	if (isNaN(n) || n === 0) return '-';
	const k = 1000, sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
	const i = Math.floor(Math.log(n) / Math.log(k));
	return parseFloat((n / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

function formatLastSeen(d) {
	if (!d) return '未知';
	if (d === '0001-01-01T00:00:00Z') return '刚刚';
	const t = new Date(d);
	if (isNaN(t)) return '无效时间';
	const diff = (Date.now() - t) / 1000;
	if (diff < 0) return t.toLocaleString('zh-CN');
	if (diff < 60) return '刚刚';
	const mins = diff / 60, hrs = mins / 60, days = hrs / 24;
	if (mins < 60) return `${Math.floor(mins)} 分钟前`;
	if (hrs < 24) return `${Math.floor(hrs)} 小时前`;
	if (days < 30) return `${Math.floor(days)} 天前`;
	return t.toISOString().slice(0, 10);
}

async function initRegionMap() {
	const cacheKey = 'ts_derp_cache', ttl = 7 * 86400000;
	try {
		const c = localStorage.getItem(cacheKey);
		if (c) {
			const d = JSON.parse(c);
			if (Date.now() - d.timestamp < ttl) { regionCodeMap = d.data; return; }
		}
	} catch (e) {}
	try {
		const r = await fetch(derpMapUrl);
		if (!r.ok) return;
		const data = await r.json();
		const m = {};
		for (const rid in data.Regions) {
			const rg = data.Regions[rid];
			const code = (rg.RegionCode || '').toLowerCase();
			m[code] = rg.RegionName || rg.RegionCode || `区域 ${rid}`;
		}
		regionCodeMap = m;
		localStorage.setItem(cacheKey, JSON.stringify({ timestamp: Date.now(), data: m }));
	} catch (e) {}
}

function fmtConn(info) {
	if (!info) return '-';
	if (typeof info === 'string' && info.length === 3)
		return regionCodeMap[info.toLowerCase()] || info;
	return info;
}

function renderStatus(status) {
	if (!status || !status.hasOwnProperty('status'))
		return E('div', { class: 'ts-card' }, [
			E('div', { class: 'ts-card-title' }, '状态'),
			E('div', { class: 'ts-card-body' }, E('em', {}, '正在获取数据...'))
		]);

	if (status.status === 'not_installed')
		return E('div', { class: 'ts-card' }, [
			E('div', { class: 'ts-card-title' }, '状态'),
			E('div', { class: 'ts-card-body ts-error' }, [E('strong', {}, 'Tailscale 未安装')])
		]);

	if (status.status === 'logout')
		return E('div', { class: 'ts-card' }, [
			E('div', { class: 'ts-card-title' }, '状态'),
			E('div', { class: 'ts-card-body ts-warning' }, [
				E('strong', {}, '已登出'),
				E('p', {}, '请使用下方登录按钮进行身份验证。')
			])
		]);

	if (status.status !== 'running')
		return E('div', { class: 'ts-card' }, [
			E('div', { class: 'ts-card-title' }, '状态'),
			E('div', { class: 'ts-card-body ts-error' }, [E('strong', {}, '服务未运行')])
		]);

	const items = [
		['状态', E('span', { class: 'ts-badge ts-badge-success' }, '运行中')],
		['版本', status.version || '未知'],
		['IPv4', status.ipv4 || '未知'],
		['IPv6', status.ipv6 || '未知'],
		['Tailscale 网络', status.domain_name || '未知'],
		['TUN 模式', status.TUNMode ? '是' : '否']
	];

	return E('div', { class: 'ts-card' }, [
		E('div', { class: 'ts-card-title' }, '服务状态'),
		E('div', { class: 'ts-card-body' },
			E('div', { class: 'ts-grid' },
				items.map(([l, v]) => E('div', { class: 'ts-grid-item' }, [
					E('div', { class: 'ts-grid-label' }, l),
					E('div', { class: 'ts-grid-value' }, v)
				]))
			)
		)
	]);
}

function renderDevices(status) {
	if (!status || status.status !== 'running')
		return E('div', { class: 'ts-card' }, [
			E('div', { class: 'ts-card-title' }, '设备'),
			E('div', { class: 'ts-card-body ts-empty' }, status ? 'Tailscale 未运行' : '正在获取数据...')
		]);

	const peers = status.peers;
	if (!peers || Object.keys(peers).length === 0)
		return E('div', { class: 'ts-card' }, [
			E('div', { class: 'ts-card-title' }, '设备'),
			E('div', { class: 'ts-card-body ts-empty' }, '暂无设备连接。')
		]);

	const entries = Object.entries(peers);
	const headers = ['状态', '设备', 'IP', '系统', '连接', '↓ 流量', '↑ 流量', '最后在线'];

	return E('div', { class: 'ts-card' }, [
		E('div', { class: 'ts-card-title' }, E('span', {}, `设备 ` + E('small', { style: 'color:#888;' }, `(${entries.length})`))),
		E('div', { class: 'ts-card-body' },
			E('div', { class: 'ts-table-wrap' },
				E('table', { class: 'ts-table' }, [
					E('thead', {}, E('tr', {}, headers.map(h => E('th', {}, h)))),
					E('tbody', {}, entries.map(([id, p]) => {
						const dot = p.online ? (p.exit_node ? 'ts-dot-online ts-blue' : 'ts-dot-online ts-green') : 'ts-dot-online ts-gray';
						const label = p.exit_node ? '出口' : (p.online ? '在线' : '离线');
						return E('tr', {}, [
							E('td', {}, E('span', { class: dot, title: label })),
							E('td', {}, E('strong', {}, p.hostname || id)),
							E('td', { class: 'ts-mono' }, p.ip || '-'),
							E('td', {}, p.ostype || '-'),
							E('td', {}, fmtConn(p.linkadress)),
							E('td', { class: 'ts-mono' }, formatBytes(p.rx)),
							E('td', { class: 'ts-mono' }, formatBytes(p.tx)),
							E('td', {}, formatLastSeen(p.lastseen))
						]);
					}))
				])
			)
		)
	]);
}

function getRunningStatus() {
	return L.resolveDefault(callGetStatus(), { running: false });
}

return view.extend({

	load() {
		return Promise.all([
			L.resolveDefault(callGetStatus(), { running: '', peers: {} }),
			L.resolveDefault(callGetSettings(), {}),
			L.resolveDefault(callGetSubroutes(), { routes: [] })
		]).then(([status, rpc_settings, subroutes]) => {
			return uci.load('tailscale').then(() => {
				if (uci.get('tailscale', 'settings') === null) {
					uci.add('tailscale', 'settings', 'settings');
					uci.set('tailscale', 'settings', 'service_enabled', '1');
					uci.set('tailscale', 'settings', 'fw_mode', 'nftables');
					uci.set('tailscale', 'settings', 'accept_routes', rpc_settings.accept_routes ? '1' : '0');
					uci.set('tailscale', 'settings', 'advertise_exit_node', (rpc_settings.advertise_exit_node || false) ? '1' : '0');
					uci.set('tailscale', 'settings', 'advertise_routes', (rpc_settings.advertise_routes || []).join(', '));
					uci.set('tailscale', 'settings', 'exit_node', rpc_settings.exit_node || '');
					uci.set('tailscale', 'settings', 'exit_node_allow_lan_access', (rpc_settings.exit_node_allow_lan_access || false) ? '1' : '0');
					uci.set('tailscale', 'settings', 'ssh', (rpc_settings.ssh || false) ? '1' : '0');
					uci.set('tailscale', 'settings', 'shields_up', (rpc_settings.shields_up || false) ? '1' : '0');
					uci.set('tailscale', 'settings', 'runwebclient', (rpc_settings.runwebclient || false) ? '1' : '0');
					uci.set('tailscale', 'settings', 'nosnat', (rpc_settings.nosnat || false) ? '1' : '0');
					uci.set('tailscale', 'settings', 'dns_mode', 'disabled');
					uci.set('tailscale', 'settings', 'daemon_reduce_memory', '0');
					uci.set('tailscale', 'settings', 'enable_relay', '0');
					uci.set('tailscale', 'settings', 'relay_server_port', '40000');
					uci.set('tailscale', 'settings', 'disable_fw_config', '0');
					return uci.save();
				}
				return uci.save().catch(() => {});
			}).then(() => {
				if (uci.get('tailscale', 'settings', 'dns_mode') === null)
					uci.set('tailscale', 'settings', 'dns_mode', 'disabled');
				return [status, rpc_settings, subroutes];
			});
		});
	},

	render([status = {}, rpc_settings = {}, subroutes_obj = {}]) {
		const subroutes = subroutes_obj.routes || [];
		loadTailscaleCSS();

		map = new form.Map('tailscale', 'Tailscale',
			'安全组网 VPN — 随时随地连接你的设备，零配置。');

		// --- 状态区域 ---
		const statusSection = map.section(form.NamedSection, '_status');
		statusSection.anonymous = true;
		statusSection.render = function() {
			L.Poll.add(() => getRunningStatus().then(res => {
				const el = document.getElementById('ts_status_view');
				if (el) el.replaceChildren(renderStatus(res));
				const dev = document.getElementById('ts_devices_view');
				if (dev) dev.replaceChildren(renderDevices(res));

				// 切换按钮状态
				const lb = document.getElementById('ts_login_btn');
				if (lb) lb.disabled = (res.status !== 'logout');
				const lo = document.getElementById('ts_logout_btn');
				if (lo) lo.disabled = (res.status !== 'running');
			}), 10);

			return E('div', { class: 'ts-status-section' }, [
				E('div', { id: 'ts_status_view', class: 'ts-card' }, E('em', {}, '正在获取数据...')),
				E('div', { id: 'ts_devices_view', class: 'ts-card' }, E('em', {}, '正在获取数据...'))
			]);
		};

		// --- 设置区域 ---
		const s = map.section(form.NamedSection, 'settings', 'settings', null);
		s.dynamic = true;

		// 通用设置选项卡
		s.tab('general', '通用设置');
		for (const [type, name, title, desc, opts] of generalConf) {
			const o = s.taboption('general', type, name, title, desc);
			if (opts) {
				if (opts.values) opts.values.forEach(v => o.value(...(Array.isArray(v) ? v : [v])));
				if (opts.rmempty !== undefined) o.rmempty = opts.rmempty;
			}
		}

		const relayPort = s.taboption('general', form.Value, 'relay_server_port', '中继端口', 'UDP 端口，用于中继服务。');
		relayPort.datatype = 'port';
		relayPort.placeholder = '40000';
		relayPort.rmempty = false;
		relayPort.depends('enable_relay', '1');

		const en = s.taboption('general', form.ListValue, 'exit_node', '出口节点',
			'选择一台设备作为出口节点。设置后允许本地局域网访问。');
		en.value('', '无');
		if (status.peers) {
			Object.values(status.peers).forEach(p => {
				if (p.exit_node_option) {
					const ip = (p.ip || '').split('<br>')[0];
					en.value(ip, p.hostname ? `${p.hostname} (${ip})` : ip);
				}
			});
		}
		en.rmempty = true;
		en.cfgvalue = function() {
			if (status && status.status === 'running' && status.peers) {
				for (const id in status.peers) {
					if (status.peers[id].exit_node)
						return status.peers[id].ip.split('<br>')[0];
				}
			}
			return uci.get('tailscale', 'settings', 'exit_node') || '';
		};

		const o = s.taboption('general', form.DynamicList, 'advertise_routes', '广播路由',
			'要广播的子网路由。可选择自动检测的子网或手动输入 CIDR（逗号分隔）。');
		subroutes.forEach(subnet => o.value(subnet, subnet));
		o.rmempty = true;

		const fwBtn = s.taboption('general', form.Button, '_setup_firewall', '自动配置防火墙');
		fwBtn.description = '创建 Tailscale 网络接口、防火墙区域和转发规则，用于站点互联和出口节点。';
		fwBtn.inputstyle = 'action';
		fwBtn.onclick = function() {
			return callSetupFirewall().then(res => {
				ui.addNotification(null, E('p', {}, res?.message || '防火墙配置已完成。'), 'info');
			}).catch(err => {
				ui.addNotification(null, E('p', {}, `错误: ${err?.message || err}`), 'error');
			});
		};

		// 账户选项卡
		s.tab('account', '账户');
		for (const [type, name, title, desc, opts] of daemonConf) {
			const o = s.taboption('account', type, name, title, desc);
			if (opts?.rmempty !== undefined) o.rmempty = opts.rmempty;
		}

		const loginBtn = s.taboption('account', form.Button, '_login', '登录', '获取此设备的身份验证链接。');
		loginBtn.inputstyle = 'apply';
		loginBtn.id = 'ts_login_btn';

		const custUrl = s.taboption('account', form.Value, 'custom_login_url', '自定义登录服务器',
			'Headscale 或其他控制平面 URL。留空使用默认 Tailscale。');
		custUrl.placeholder = '';
		custUrl.rmempty = true;

		const custKey = s.taboption('account', form.Value, 'custom_login_AuthKey', '自定义认证密钥',
			'自定义登录服务器的认证密钥。');
		custKey.placeholder = '';
		custKey.rmempty = true;

		const logoutBtn = s.taboption('account', form.Button, '_logout', '登出', '断开此设备与 Tailscale 网络的连接。');
		logoutBtn.inputstyle = 'apply';
		logoutBtn.id = 'ts_logout_btn';

		loginBtn.onclick = function() {
			const ci = document.getElementById('widget.cbid.tailscale.settings.custom_login_url');
			const ai = document.getElementById('widget.cbid.tailscale.settings.custom_login_AuthKey');
			const win = window.open('', '_blank');
			if (!win) {
				ui.addTimeLimitedNotification(null, [E('p', '弹窗被拦截。')], 8000, 'error');
				return;
			}
			ui.showModal('正在获取登录链接...', E('em', {}, '请稍候，最多 30 秒。'));
			callDoLogin({
				loginserver: ci?.value || '',
				loginserver_authkey: ai?.value || ''
			}).then(res => {
				ui.hideModal();
				if (res?.url) {
					win.location.href = res.url;
				} else {
					win.document.body.innerHTML = '<h2>错误</h2><p>获取登录链接失败。</p>';
				}
			}).catch(err => {
				ui.hideModal();
				win.document.body.innerHTML = '<h2>错误</h2><p>' + (err?.message || err) + '</p>';
			});
		};

		logoutBtn.onclick = function() {
			ui.showModal('确认登出', E('div', {}, [
				E('p', {}, '确定要断开此设备与 Tailscale 网络的连接吗？之后需要重新验证。'),
				E('div', { class: 'ts-modal-actions' }, [
					E('button', { class: 'cbi-button', click: ui.hideModal }, '取消'),
					E('button', {
						class: 'cbi-button cbi-button-negative',
						click: function() {
							ui.hideModal();
							ui.showModal('正在登出...', E('em', {}, '请稍候。'));
							return callDoLogout().then(() => {
								ui.hideModal();
								ui.addTimeLimitedNotification(null, [E('p', '已登出。')], 5000, 'info');
							}).catch(err => {
								ui.hideModal();
								ui.addTimeLimitedNotification(null, [E('p', `登出失败: ${err?.message || err}`)], 7000, 'error');
							});
						}
					}, '登出')
				])
			]));
		};

		// 设备选项卡
		s.tab('devices', '设备');
		const devSec = s.taboption('devices', form.DummyValue, '_devices');
		devSec.render = function() {
			return E('div', { class: 'ts-card' }, renderDevices(status));
		};

		return map.render();
	},

	handleSaveApply(ev, mode) {
		return map.save().then(() => ui.changes.apply(mode === '0'));
	},
	handleSave: null,
	handleReset: null
});
