export type VendorType = 'cisco_ios' | 'cisco_xe' | 'cisco_xr' | 'huawei' | 'h3c' | 'zte';

export interface CliRenderInput {
  vendor: VendorType;
  ifName: string;
  ospfProcessId: string;
  areaId: string;
  newCost: number;
  saveConfig?: boolean;
  commitConfirmed?: boolean;
}

export interface CliRenderResult {
  commands: string[];
  renderedCli: string;
  postCheckCommand: string;
  commitConfirmedMode: string;
}

export function renderVendorOspfCli(input: CliRenderInput): CliRenderResult {
  const {
    vendor,
    ifName,
    ospfProcessId,
    areaId,
    newCost,
    saveConfig = true,
    commitConfirmed = process.env.ENABLE_COMMIT_CONFIRMED !== 'false',
  } = input;

  if (vendor === 'cisco_ios' || vendor === 'cisco_xe') {
    const commands = [
      'configure terminal',
      `interface ${ifName}`,
      ` ip ospf cost ${newCost}`,
      'end',
      ...(saveConfig ? ['write memory'] : []),
    ];
    return {
      commands,
      renderedCli: commands.join('\n'),
      postCheckCommand: `show ip ospf interface ${ifName}`,
      commitConfirmedMode: 'standard',
    };
  }

  if (vendor === 'cisco_xr') {
    const commitCmds = saveConfig
      ? commitConfirmed
        ? ['commit confirmed 60', 'commit']
        : ['commit']
      : ['abort'];
    const commands = [
      'configure terminal',
      `router ospf ${ospfProcessId}`,
      ` area ${areaId}`,
      `  interface ${ifName}`,
      `   cost ${newCost}`,
      ...commitCmds,
      'end',
    ];
    return {
      commands,
      renderedCli: commands.join('\n'),
      postCheckCommand: `show ospf ${ospfProcessId} interface ${ifName}`,
      commitConfirmedMode: saveConfig && commitConfirmed ? 'commit confirmed 60' : 'standard',
    };
  }

  if (vendor === 'huawei') {
    const commitCmds = commitConfirmed ? ['commit trial 60', 'commit'] : ['commit'];
    const commands = [
      'system-view',
      `interface ${ifName}`,
      ` ospf cost ${newCost}`,
      ' quit',
      ...commitCmds,
      'return',
      ...(saveConfig ? ['save'] : []),
    ];
    return {
      commands,
      renderedCli: commands.join('\n'),
      postCheckCommand: `display ospf interface ${ifName}`,
      commitConfirmedMode: commitConfirmed ? 'commit trial 60' : 'standard',
    };
  }

  if (vendor === 'h3c') {
    const commands = [
      'system-view',
      `interface ${ifName}`,
      ` ospf cost ${newCost}`,
      ' quit',
      'return',
      ...(saveConfig ? ['save force'] : []),
    ];
    return {
      commands,
      renderedCli: commands.join('\n'),
      postCheckCommand: `display ospf interface ${ifName}`,
      commitConfirmedMode: 'standard',
    };
  }

  // ZTE ZXR10
  const commands = [
    'configure terminal',
    `router ospf ${ospfProcessId}`,
    ` area ${areaId}`,
    `  interface ${ifName}`,
    `   cost ${newCost}`,
    '  exit',
    ' exit',
    'exit',
    ...(saveConfig ? ['write'] : []),
  ];
  return {
    commands,
    renderedCli: commands.join('\n'),
    postCheckCommand: `show ip ospf interface ${ifName}`,
    commitConfirmedMode: 'standard',
  };
}

export function simulatePostCheckOutput(params: {
  vendor: VendorType;
  hostname: string;
  ifName: string;
  ospfProcessId: string;
  areaId: string;
  verifiedCost: number;
  operStatus: string;
}): string {
  const { vendor, hostname, ifName, ospfProcessId, areaId, verifiedCost, operStatus } = params;
  const lineProto = operStatus === 'up' ? 'up' : 'down';

  if (vendor === 'cisco_ios' || vendor === 'cisco_xe') {
    return [
      `${hostname}# show ip ospf interface ${ifName}`,
      `${ifName} is ${operStatus}, line protocol is ${lineProto}`,
      `  Process ID ${ospfProcessId}, Router ID 10.254.0.1, Network Type POINT_TO_POINT, Cost: ${verifiedCost}`,
      `  Transmit Delay is 1 sec, State POINT_TO_POINT, Area ${areaId}`,
    ].join('\n');
  }

  if (vendor === 'cisco_xr') {
    return [
      `RP/0/RP0/CPU0:${hostname}# show ospf ${ospfProcessId} interface ${ifName}`,
      `${ifName} is ${operStatus}, line protocol is ${lineProto}`,
      `  Area ${areaId}, Process ID ${ospfProcessId}, Network Type POINT_TO_POINT, Cost: ${verifiedCost}`,
    ].join('\n');
  }

  if (vendor === 'zte') {
    return [
      `${hostname}# show ip ospf interface ${ifName}`,
      `Interface ${ifName} is ${operStatus}, line protocol is ${lineProto}`,
      `  OSPF Process ${ospfProcessId}, Area ${areaId}, Network Type P2P`,
      `  Cost: ${verifiedCost}, State: Point-to-Point, Hello: 10, Dead: 40`,
    ].join('\n');
  }

  return [
    `<${hostname}> display ospf interface ${ifName}`,
    `         OSPF Process ${ospfProcessId}`,
    ` Area: ${areaId}`,
    ` Interface: ${ifName} (${operStatus})`,
    ` Cost: ${verifiedCost}       State: P-2-P        Type: P2P        MTU: 1500`,
  ].join('\n');
}
