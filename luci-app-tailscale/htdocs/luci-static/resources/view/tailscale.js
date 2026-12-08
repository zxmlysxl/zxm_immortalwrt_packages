'use strict';
require 'view';
require 'form';
require 'rpc';
require 'ui';
require 'uci';

const callGetStatus = rpc.declare({ object: 'tailscale', method: 'get_status' });
const callGetSettings = rpc.declare({ object: 'tailscale', method: 'get_settings' });
const callDoLogin = rpc.declare({ object: 'tailscale', method: 'do_login', params: ['form_data'] });
const callDoLogout = rpc.declare({ object: 'tailscale', method: 'do_logout' });
const callGetSubroutes = rpc.declare({ object: 'tailscale', method: 'get_subroutes' });
const callSetupFirewall = rpc.declare({ object: 'tailscale', method: 'setup_firewall' });

let map;

const generalConf = [
	[form.Flag, 'service_enabled', _('Enable Tailscale Service'), _('Start the Tailscale service on boot. Disable to stop and remove from autostart.'), { rmempty: false }],
	[form.ListValue, 'fw_mode', _('Firewall Mode'), _('Firewall backend. Restart required for changes to take effect.'), { values: [['nftables', 'nftables'], ['iptables', 'iptables']], rmempty: false }],
	[form.Flag, 'accept_routes', _('Accept Routes'), _('Accept subnet routes advertised by other nodes in your tailnet.'), { rmempty: false }],
	[form.Flag, 'advertise_exit_node', _('Advertise as Exit Node'), _('Offer this router as an exit node for other tailnet members.'), { rmempty: false }],
	[form.Flag, 'exit_node_allow_lan_access', _('Exit Node: Allow LAN Access'), _('Allow exit-node traffic to reach your local LAN.'), { rmempty: false }],
	[form.Flag, 'runwebclient', _('Web UI (port 5252)'), _('Expose a local web UI for Tailscale on port 5252.'), { rmempty: false }],
	[form.Flag, 'nosnat', _('Disable SNAT for Advertised Routes'), _('Turn off source-NAT for traffic destined to advertised subnets. Advanced.'), { rmempty: false }],
	[form.Flag, 'shields_up', _('Shields Up'), _('Block all inbound connections to this node from the tailnet.'), { rmempty: false }],
	[form.Flag, 'ssh', _('Enable Tailscale SSH'), _('Allow SSH connections via Tailscale.'), { rmempty: false }],
	[form.ListValue, 'dns_mode', _('DNS Mode'), _('Control how DNS is handled.'), {
		values: [
			['disabled', _('Disabled (use system DNS)')],
			['magicdns', 'MagicDNS (Tailscale-managed)'],
			['openwrt_forward', _('OpenWrt Forward (dnsmasq)')]
		], rmempty: false
	}],
	[form.Flag, 'enable_relay', _('Peer Relay Server'), _('Run this router as a DERP/relay server. Requires public IP.'), { rmempty: false }]
];

const daemonConf = [
	[form.Flag, 'daemon_reduce_memory', _('Reduce Memory Usage'), _('Lower memory footprint at a small performance cost (GOGC=10).'), { rmempty: false }]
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
	if (!d) return _('N/A');
	if (d === '0001-01-01T00:00:00Z') return _('Now');
	const t = new Date(d);
	if (isNaN(t)) return _('Invalid Date');
	const diff = (Date.now() - t) / 1000;
	if (diff < 0) return t.toLocaleString();
	if (diff < 60) return _('Just now');
	const mins = diff / 60, hrs = mins / 60, days = hrs / 24;
	const fmt = (n, s, p) => `${Math.floor(n)} ${Math.floor(n) === 1 ? _(s) : _(p)} ${_('ago')}`;
	if (mins < 60) return fmt(mins, 'minute', 'minutes');
	if (hrs < 24) return fmt(hrs, 'hour', 'hours');
	if (days < 30) return fmt(days, 'day', 'days');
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
			m[code] = rg.RegionName || rg.RegionCode || `Region ${rid}`;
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
		return E('em', {}, _('Collecting data ...'));

	if (status.health) {
		ui.addNotification('ts-health', E('p', {}, _('Health: %s').format(status.health)), 'warn');
	}

	if (status.status === 'not_installed')
		return E('div', { class: 'ts-card' }, [
			E('div', { class: 'ts-card-title' }, _('Status')),
			E('div', { class: 'ts-card-body ts-error' }, [E('strong', {}, _('TAILSCALE NOT INSTALLED'))])
		]);

	if (status.status === 'logout')
		return E('div', { class: 'ts-card' }, [
			E('div', { class: 'ts-card-title' }, _('Status')),
			E('div', { class: 'ts-card-body ts-warning' }, [
				E('strong', {}, _('LOGGED OUT')),
				E('p', {}, _('Use the login button below to authenticate.'))
			])
		]);

	if (status.status !== 'running')
		return E('div', { class: 'ts-card' }, [
			E('div', { class: 'ts-card-title' }, _('Status')),
			E('div', { class: 'ts-card-body ts-error' }, [E('strong', {}, _('NOT RUNNING'))])
		]);

	const items = [
		[_('Status'), E('span', { class: 'ts-badge ts-badge-success' }, _('RUNNING'))],
		[_('Version'), status.version || 'N/A'],
		[_('IPv4'), status.ipv4 || 'N/A'],
		[_('IPv6'), status.ipv6 || 'N/A'],
		[_('Tailnet'), status.domain_name || 'N/A'],
		[_('TUN Mode'), status.TUNMode ? _('Yes') : _('No')]
	];

	return E('div', { class: 'ts-card' }, [
		E('div', { class: 'ts-card-title' }, _('Service Status')),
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
			E('div', { class: 'ts-card-title' }, _('Peers')),
			E('div', { class: 'ts-card-body ts-empty' }, status ? _('Tailscale not running') : _('Collecting data ...'))
		]);

	const peers = status.peers;
	if (!peers || Object.keys(peers).length === 0)
		return E('div', { class: 'ts-card' }, [
			E('div', { class: 'ts-card-title' }, _('Peers')),
			E('div', { class: 'ts-card-body ts-empty' }, _('No peer devices found.'))
		]);

	const entries = Object.entries(peers);
	const headers = [_('Status'), _('Host'), _('IP'), _('OS'), _('Conn'), _('↓ RX'), _('↑ TX'), _('Seen')];

	return E('div', { class: 'ts-card' }, [
		E('div', { class: 'ts-card-title' }, E('span', {}, _('Peers ') + E('small', { style: 'color:#888;' }, '(' + entries.length + ')'))),
		E('div', { class: 'ts-card-body' },
			E('div', { class: 'ts-table-wrap' },
				E('table', { class: 'ts-table' }, [
					E('thead', {}, E('tr', {}, headers.map(h => E('th', {}, h)))),
					E('tbody', {}, entries.map(([id, p]) => {
						const dot = p.online ? (p.exit_node ? 'ts-dot-online ts-blue' : 'ts-dot-online ts-green') : 'ts-dot-online ts-gray';
						const label = p.exit_node ? _('Exit') : (p.online ? _('Online') : _('Offline'));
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

		map = new form.Map('tailscale', _('Tailscale'),
			_('Secure mesh VPN — connect your devices anywhere, with zero configuration.'));

		// --- Status section ---
		const statusSection = map.section(form.NamedSection, '_status');
		statusSection.anonymous = true;
		statusSection.render = function() {
			L.Poll.add(() => getRunningStatus().then(res => {
				const el = document.getElementById('ts_status_view');
				if (el) el.replaceChildren(renderStatus(res));
				const dev = document.getElementById('ts_devices_view');
				if (dev) dev.replaceChildren(renderDevices(res));

				// Toggle button states
				const lb = document.getElementById('ts_login_btn');
				if (lb) lb.disabled = (res.status !== 'logout');
				const lo = document.getElementById('ts_logout_btn');
				if (lo) lo.disabled = (res.status !== 'running');
			}), 10);

			return E('div', { class: 'ts-status-section' }, [
				E('div', { id: 'ts_status_view', class: 'ts-card' }, E('em', {}, _('Collecting data ...'))),
				E('div', { id: 'ts_devices_view', class: 'ts-card' }, E('em', {}, _('Collecting data ...')))
			]);
		};

		// --- Settings section ---
		const s = map.section(form.NamedSection, 'settings', 'settings', null);
		s.dynamic = true;

		// General tab
		s.tab('general', _('General'));
		for (const [type, name, title, desc, opts] of generalConf) {
			const o = s.taboption('general', type, name, title, desc);
			if (opts) {
				if (opts.values) opts.values.forEach(v => o.value(...(Array.isArray(v) ? v : [v])));
				if (opts.rmempty !== undefined) o.rmempty = opts.rmempty;
			}
		}

		const relayPort = s.taboption('general', form.Value, 'relay_server_port', _('Relay Port'), _('UDP port for peer relay service.'));
		relayPort.datatype = 'port';
		relayPort.placeholder = '40000';
		relayPort.rmempty = false;
		relayPort.depends('enable_relay', '1');

		const en = s.taboption('general', form.ListValue, 'exit_node', _('Exit Node'),
			_('Select a peer as exit node. When set, LAN access is implied.'));
		en.value('', _('None'));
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

		const o = s.taboption('general', form.DynamicList, 'advertise_routes', _('Advertise Routes'),
			_('Subnet routes to advertise. Select auto-detected subnets or type custom CIDR blocks (comma-separated).'));
		subroutes.forEach(subnet => o.value(subnet, subnet));
		o.rmempty = true;

		const fwBtn = s.taboption('general', form.Button, '_setup_firewall', _('Auto Configure Firewall'));
		fwBtn.description = _('Creates the tailscale network interface, firewall zones and forwarding rules needed for site-to-site and exit node operation.');
		fwBtn.inputstyle = 'action';
		fwBtn.onclick = function() {
			return callSetupFirewall().then(res => {
				ui.addNotification(null, E('p', {}, res?.message || _('Firewall applied.')), 'info');
			}).catch(err => {
				ui.addNotification(null, E('p', {}, _('Error: %s').format(err?.message || err)), 'error');
			});
		};

		// Account tab
		s.tab('account', _('Account'));
		for (const [type, name, title, desc, opts] of daemonConf) {
			const o = s.taboption('account', type, name, title, desc);
			if (opts?.rmempty !== undefined) o.rmempty = opts.rmempty;
		}

		const loginBtn = s.taboption('account', form.Button, '_login', _('Login'), _('Get authentication URL for this device.'));
		loginBtn.inputstyle = 'apply';
		loginBtn.id = 'ts_login_btn';

		const custUrl = s.taboption('account', form.Value, 'custom_login_url', _('Custom Login Server'),
			_('Headscale or other control-plane URL. Leave empty for default Tailscale.'));
		custUrl.placeholder = '';
		custUrl.rmempty = true;

		const custKey = s.taboption('account', form.Value, 'custom_login_AuthKey', _('Custom Auth Key'),
			_('Authentication key for custom login server.'));
		custKey.placeholder = '';
		custKey.rmempty = true;

		const logoutBtn = s.taboption('account', form.Button, '_logout', _('Logout'), _('Disconnect and expire this node key.'));
		logoutBtn.inputstyle = 'apply';
		logoutBtn.id = 'ts_logout_btn';

		loginBtn.onclick = function() {
			const ci = document.getElementById('widget.cbid.tailscale.settings.custom_login_url');
			const ai = document.getElementById('widget.cbid.tailscale.settings.custom_login_AuthKey');
			const win = window.open('', '_blank');
			if (!win) {
				ui.addTimeLimitedNotification(null, [E('p', _('Popup blocked.'))], 8000, 'error');
				return;
			}
			ui.showModal(_('Getting login URL ...'), E('em', {}, _('Please wait up to 30s.')));
			callDoLogin({
				loginserver: ci?.value || '',
				loginserver_authkey: ai?.value || ''
			}).then(res => {
				ui.hideModal();
				if (res?.url) {
					win.location.href = res.url;
				} else {
					win.document.body.innerHTML = '<h2>Error</h2><p>Failed to get login URL.</p>';
				}
			}).catch(err => {
				ui.hideModal();
				win.document.body.innerHTML = '<h2>Error</h2><p>' + (err?.message || err) + '</p>';
			});
		};

		logoutBtn.onclick = function() {
			ui.showModal(_('Confirm Logout'), E('div', {}, [
				E('p', {}, _('Disconnect this device from your tailnet? You will need to re-authenticate.')),
				E('div', { class: 'ts-modal-actions' }, [
					E('button', { class: 'cbi-button', click: ui.hideModal }, _('Cancel')),
					E('button', {
						class: 'cbi-button cbi-button-negative',
						click: function() {
							ui.hideModal();
							ui.showModal(_('Logging out ...'), E('em', {}, _('Wait.')));
							return callDoLogout().then(() => {
								ui.hideModal();
								ui.addTimeLimitedNotification(null, [E('p', _('Logged out.'))], 5000, 'info');
							}).catch(err => {
								ui.hideModal();
								ui.addTimeLimitedNotification(null, [E('p', _('Failed: %s').format(err?.message || err))], 7000, 'error');
							});
						}
					}, _('Logout'))
				])
			]));
		};

		// Devices tab
		s.tab('devices', _('Devices'));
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
