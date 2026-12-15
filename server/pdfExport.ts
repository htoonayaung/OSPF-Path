import type { OspfCostChangeJoinedRow, OspfInterfaceJoinedRow } from './db.ts';

function sanitizeCsvCell(raw: string | number | null | undefined): string {
  const str = raw === null || raw === undefined ? '' : String(raw);
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildInterfacesCsv(
  interfaces: OspfInterfaceJoinedRow[],
  pairNameByIfId: Map<number, string>
): string {
  const headers = [
    'Interface ID',
    'Router',
    'Mgmt IP',
    'Vendor',
    'OSPF Process',
    'Area ID',
    'Interface',
    'Oper Status',
    'Current Cost',
    'Default Cost',
    'Cost Modified',
    'Util In %',
    'Util Out %',
    'Peak Util %',
    'Local /30 IP',
    'Peer /30 IP',
    'RTT Avg (ms)',
    'Packet Loss %',
    'Latency SLA',
    'Link Pair',
    'Last Synced (UTC)',
  ];

  const rows = interfaces.map((i) => {
    const peak = Math.max(i.util_in_pct, i.util_out_pct).toFixed(1);
    return [
      i.id,
      i.hostname,
      i.mgmt_ip,
      i.vendor,
      i.ospf_process_id,
      i.area_id,
      i.if_name,
      i.oper_status,
      i.current_cost,
      i.default_cost,
      i.current_cost !== i.default_cost ? 'yes' : 'no',
      i.util_in_pct.toFixed(1),
      i.util_out_pct.toFixed(1),
      peak,
      i.local_p2p_ip ?? '',
      i.peer_p2p_ip ?? '',
      i.rtt_avg_ms !== null && i.rtt_avg_ms !== undefined ? i.rtt_avg_ms.toFixed(1) : '',
      i.packet_loss_pct.toFixed(1),
      i.latency_status,
      pairNameByIfId.get(i.id) ?? '',
      i.last_synced_at,
    ]
      .map(sanitizeCsvCell)
      .join(',');
  });

  return [headers.join(','), ...rows].join('\r\n');
}

export function buildChangesCsv(changes: OspfCostChangeJoinedRow[]): string {
  const headers = [
    'Change ID',
    'Timestamp (UTC)',
    'Router',
    'Mgmt IP',
    'Vendor',
    'Interface',
    'OSPF Area',
    'Old Cost',
    'New Cost',
    'Pre Util In %',
    'Pre Util Out %',
    'Post Util In %',
    'Post Util Out %',
    'Status',
    'Operator',
    'Pre-Check Summary',
    'Reason',
    'Rolled Back At',
  ];

  const rows = changes.map((c) =>
    [
      c.id,
      c.created_at,
      c.hostname,
      c.mgmt_ip,
      c.vendor,
      c.if_name,
      c.area_id,
      c.old_cost,
      c.new_cost,
      c.pre_util_in_pct ?? '',
      c.pre_util_out_pct ?? '',
      c.post_util_in_pct ?? '',
      c.post_util_out_pct ?? '',
      c.status,
      c.applied_by,
      c.pre_check_summary ?? '',
      c.reason,
      c.rolled_back_at ?? '',
    ]
      .map(sanitizeCsvCell)
      .join(',')
  );

  return [headers.join(','), ...rows].join('\r\n');
}

function escapePdfText(text: string): string {
  return text
    .replace(/[^\x20-\x7E]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function renderMonospacePdf(lines: string[]): Buffer {
  const linesPerPage = 48;
  const pages: string[][] = [];
  for (let i = 0; i < lines.length; i += linesPerPage) {
    pages.push(lines.slice(i, i + linesPerPage));
  }
  if (pages.length === 0) pages.push(['No records found.']);

  const objects: string[] = [];
  const pageObjectIds: number[] = [];

  objects.push('');
  objects.push('');
  objects.push('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>\nendobj\n');

  let nextId = 4;
  for (const pageLines of pages) {
    const contentId = nextId++;
    const pageId = nextId++;
    pageObjectIds.push(pageId);

    const streamOps = ['BT', '/F1 8.5 Tf', '36 760 Td', '13 TL'];
    for (let idx = 0; idx < pageLines.length; idx++) {
      const escaped = escapePdfText(pageLines[idx]);
      if (idx === 0) {
        streamOps.push(`(${escaped}) Tj`);
      } else {
        streamOps.push(`T* (${escaped}) Tj`);
      }
    }
    streamOps.push('ET');
    const stream = streamOps.join('\n');

    objects.push(
      `${contentId} 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream\nendobj\n`
    );
    objects.push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`
    );
  }

  objects[0] = '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
  objects[1] = `2 0 obj\n<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjectIds.length} >>\nendobj\n`;

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }

  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'utf8');
}

function appendInterfaceSectionLines(
  lines: string[],
  interfaces: OspfInterfaceJoinedRow[],
  pairNameByIfId: Map<number, string>
): void {
  lines.push('------------------------------------------------------------------------------------------------------------');
  lines.push('Router               Interface              State Cost(Def)    Util In/Out    P2P RTT/Loss     Pair');
  lines.push('------------------------------------------------------------------------------------------------------------');

  for (const i of interfaces.slice(0, 260)) {
    const router = i.hostname.slice(0, 19).padEnd(20, ' ');
    const iface = i.if_name.slice(0, 21).padEnd(22, ' ');
    const st = i.oper_status.slice(0, 4).padEnd(5, ' ');
    const cost = `${i.current_cost}(${i.default_cost})`.slice(0, 12).padEnd(13, ' ');
    const util = `${i.util_in_pct.toFixed(1)}/${i.util_out_pct.toFixed(1)}%`.padEnd(14, ' ');
    const rttPart =
      i.rtt_avg_ms !== null && i.rtt_avg_ms !== undefined
        ? `${i.rtt_avg_ms.toFixed(1)}ms/${i.packet_loss_pct.toFixed(0)}%`
        : `N/A/${i.packet_loss_pct.toFixed(0)}%`;
    const rttCol = `${rttPart} ${i.latency_status.slice(0, 4).toUpperCase()}`.slice(0, 16).padEnd(17, ' ');
    const pairName = (pairNameByIfId.get(i.id) ?? '-').slice(0, 16);
    lines.push(`${router} ${iface} ${st} ${cost} ${util} ${rttCol} ${pairName}`);
  }
}

function appendChangesSectionLines(lines: string[], changes: OspfCostChangeJoinedRow[]): void {
  lines.push('----------------------------------------------------------------------------------------------------');
  lines.push('ID   Timestamp            Router               Interface              Cost        Traffic Shift        Status');
  lines.push('----------------------------------------------------------------------------------------------------');

  for (const c of changes.slice(0, 220)) {
    const ts = c.created_at.slice(0, 19).replace('T', ' ');
    const router = c.hostname.slice(0, 19).padEnd(20, ' ');
    const iface = c.if_name.slice(0, 21).padEnd(22, ' ');
    const cost = `${c.old_cost}->${c.new_cost}`.padEnd(11, ' ');
    const shift =
      c.pre_util_in_pct !== null && c.post_util_in_pct !== null
        ? `${c.pre_util_in_pct.toFixed(1)}%->${c.post_util_in_pct.toFixed(1)}%`.padEnd(20, ' ')
        : 'N/A                 ';
    lines.push(`${String(c.id).padEnd(4, ' ')} ${ts}  ${router} ${iface} ${cost} ${shift} ${c.status}`);
    lines.push(`     By: ${c.applied_by} | Reason: ${c.reason.slice(0, 78)}`);
  }
}

export function buildInterfacesPdf(
  interfaces: OspfInterfaceJoinedRow[],
  pairNameByIfId: Map<number, string>
): Buffer {
  const upCount = interfaces.filter((i) => i.oper_status === 'up').length;
  const highUtil = interfaces.filter((i) => Math.max(i.util_in_pct, i.util_out_pct) >= 75).length;
  const lines: string[] = [
    'OSPF Link Cost Control - Interface Metrics Snapshot',
    `Generated UTC: ${new Date().toISOString()} | Links: ${interfaces.length} (Up: ${upCount}, HighUtil>=75%: ${highUtil})`,
  ];
  appendInterfaceSectionLines(lines, interfaces, pairNameByIfId);
  return renderMonospacePdf(lines);
}

export function buildChangesPdf(changes: OspfCostChangeJoinedRow[]): Buffer {
  const lines: string[] = [
    'OSPF Link Cost Control - Audit Trail Report',
    `Generated UTC: ${new Date().toISOString()} | Total Records: ${changes.length}`,
  ];
  appendChangesSectionLines(lines, changes);
  return renderMonospacePdf(lines);
}

export function buildFullOperationsReportPdf(
  interfaces: OspfInterfaceJoinedRow[],
  changes: OspfCostChangeJoinedRow[],
  pairNameByIfId: Map<number, string>
): Buffer {
  const upCount = interfaces.filter((i) => i.oper_status === 'up').length;
  const highUtil = interfaces.filter((i) => Math.max(i.util_in_pct, i.util_out_pct) >= 75).length;
  const appliedCount = changes.filter((c) => c.status === 'applied').length;
  const lines: string[] = [
    'OSPF Link Cost Control - Combined Operations & Audit Report',
    `Generated UTC: ${new Date().toISOString()}`,
    `KPIs: ${interfaces.length} OSPF Links (${upCount} up) | High Util (>=75%): ${highUtil} | Active Overrides: ${appliedCount} / ${changes.length} logged`,
    '',
    'SECTION 1: CURRENT OSPF INTERFACE METRICS',
  ];
  appendInterfaceSectionLines(lines, interfaces, pairNameByIfId);
  lines.push('');
  lines.push('SECTION 2: OSPF COST CHANGE & TRAFFIC SHIFT AUDIT HISTORY');
  appendChangesSectionLines(lines, changes);
  return renderMonospacePdf(lines);
}
