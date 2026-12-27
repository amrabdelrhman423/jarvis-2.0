/**
 * Clean real-PC telemetry defaults and dynamic briefing builder for Jarvis 2.0.
 * Zero hardcoded SaaS/business figures — all data comes live from the local Windows PC.
 */

export const INITIAL_TELEMETRY = {
  compute: {
    cpu: 0,
    mem: 0,
    memUsedGB: 0,
    memTotalGB: 0,
    gpu: null,
    gpuName: null,
    gpuTemp: null,
    vramUsedMB: null,
    vramTotalMB: null,
    batteryPct: null,
    batteryPlugged: null,
    netMbps: 0,
    netAdapter: '',
    source: 'connecting',
    hostname: 'local-pc',
    cores: 0,
    uptimeSec: 0,
    cpuHistory: [8, 10, 12, 10, 14, 12, 11, 13, 12, 11, 10, 12],
    memHistory: [40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40],
  },
  disks: [],
  topApps: [],
  ports: [],
  services: [],
  gitRepos: [],
  tasks: [],
  alerts: [],
  network: {
    latencyMs: null,
    online: true,
    netMbps: 0,
    adapter: '',
  },
  logs: [
    { time: '00:00:00', tag: 'CORE_INIT', message: 'Jarvis 2.0 real PC telemetry bridge armed', level: 'ok' },
  ],
};

export function buildLiveBriefingSteps(telemetry = INITIAL_TELEMETRY) {
  const c = telemetry?.compute || {};
  const disks = Array.isArray(telemetry?.disks) ? telemetry.disks : [];
  const repos = Array.isArray(telemetry?.gitRepos) ? telemetry.gitRepos : [];
  const services = Array.isArray(telemetry?.services) ? telemetry.services : [];
  const ports = Array.isArray(telemetry?.ports) ? telemetry.ports : [];
  const alerts = Array.isArray(telemetry?.alerts) ? telemetry.alerts : [];
  const net = telemetry?.network || {};

  const gpuPart =
    typeof c.gpu === 'number'
      ? ` GPU is at ${c.gpu}%${typeof c.gpuTemp === 'number' ? ` and ${c.gpuTemp}°C` : ''}.`
      : '';
  const batPart =
    typeof c.batteryPct === 'number'
      ? ` Battery is ${c.batteryPct}%${c.batteryPlugged ? ', plugged in' : ''}.`
      : '';

  const cDrive = disks.find((d) => /^C:/i.test(d.drive)) || disks[0];
  const diskMetric = cDrive ? `${cDrive.usedPct}% USED` : 'READY';
  const diskSub = cDrive ? `DRIVE ${cDrive.drive} · ${cDrive.freeGB} GB FREE` : 'SCANNING DRIVES';
  const diskSpeech = cDrive
    ? `Drive ${cDrive.drive.replace('\\', '')} is at ${cDrive.usedPct} percent with ${cDrive.freeGB} gigabytes free.`
    : 'Storage telemetry is still loading.';

  const dirtyRepos = repos.filter((r) => r.dirtyCount > 0);
  const netMetric = typeof net.latencyMs === 'number' ? `${net.latencyMs} ms` : net.online ? 'ONLINE' : 'OFFLINE';
  const netSub = `${ports.length} DEV PORTS · ${repos.length} GIT REPOS`;
  const netSpeech = net.online
    ? `Network latency is ${typeof net.latencyMs === 'number' ? `${net.latencyMs} milliseconds` : 'nominal'} with ${ports.length} active listening ports and ${repos.length} git repositories tracked, ${dirtyRepos.length} with uncommitted changes.`
    : 'Your internet connectivity check is currently offline.';

  const onlineSvcs = services.filter((s) => s.status === 'online').length;
  const totalSvcs = services.length;
  const svcMetric = totalSvcs ? `${onlineSvcs}/${totalSvcs}` : 'PROBING';
  const svcSpeech = totalSvcs
    ? `${onlineSvcs} of ${totalSvcs} local services are online right now.`
    : 'Checking local services now.';

  const topAlert = alerts.find((a) => a.severity === 'critical' || a.severity === 'high') || alerts[0] || null;

  return [
    {
      scene: 'orb',
      theme: 'normal',
      metric: alerts.length ? `${alerts.length} ALERT${alerts.length > 1 ? 'S' : ''}` : 'ONLINE',
      sublabel: `${String(c.hostname || 'LOCAL-PC').toUpperCase()}${typeof c.batteryPct === 'number' ? ` · BAT ${c.batteryPct}%` : ''}`,
      speech: `Good to see you. ${c.hostname || 'Your PC'} is online.${batPart}`,
      durationMs: 2600,
      logTag: 'BRIEFING',
      logMessage: 'Live PC briefing initiated',
    },
    {
      scene: 'revenue',
      theme: 'normal',
      metric: `CPU ${c.cpu || 0}%`,
      sublabel: `MEM ${c.mem || 0}%${typeof c.gpuTemp === 'number' ? ` · GPU ${c.gpuTemp}°C` : ''}`,
      speech: `CPU is at ${c.cpu || 0} percent and memory is at ${c.mem || 0} percent.${gpuPart}`,
      durationMs: 3400,
      logTag: 'COMPUTE',
      logMessage: `CPU ${c.cpu || 0}% · RAM ${c.mem || 0}%${typeof c.gpu === 'number' ? ` · GPU ${c.gpu}%` : ''}`,
    },
    {
      scene: 'globe',
      theme: 'normal',
      metric: netMetric,
      sublabel: netSub,
      speech: `${diskSpeech} ${netSpeech}`,
      durationMs: 4200,
      logTag: 'NET_DISK',
      logMessage: `${diskMetric} · ${netMetric} · ${repos.length} repos`,
    },
    {
      scene: 'servers',
      theme: 'normal',
      metric: svcMetric,
      sublabel: 'LOCAL SERVICES ONLINE',
      speech: svcSpeech,
      durationMs: 2800,
      logTag: 'SERVICES',
      logMessage: `${svcMetric} services online`,
    },
    topAlert
      ? {
          scene: 'alert',
          theme: 'alert',
          metric: topAlert.metric,
          sublabel: topAlert.sublabel,
          speech: `Heads up: ${topAlert.title}. ${topAlert.detail}. Want me to inspect it in Dev Agent?`,
          durationMs: 4000,
          triggerAlert: true,
          alert: topAlert,
        }
      : {
          scene: 'orb',
          theme: 'normal',
          metric: 'HEALTHY',
          sublabel: 'NO ACTIVE SYSTEM ALERTS',
          speech: 'All systems look healthy with no active alerts.',
          durationMs: 2800,
          logTag: 'HEALTH',
          logMessage: 'No active system alerts',
        },
  ];
}

export const BRIEFING_STEPS = buildLiveBriefingSteps(INITIAL_TELEMETRY);

export function cloneTelemetry(source = INITIAL_TELEMETRY) {
  return JSON.parse(JSON.stringify(source));
}
