import type { UiLang } from '../types/ospf';

export const UI_COPY: Record<
  UiLang,
  {
    navInterfaces: string;
    navTopology: string;
    navHistory: string;
    navInventory: string;
    navGuide: string;
    syncAll: string;
    syncing: string;
    dryRunNotice: string;
    liveModeNotice: string;
    kpiTotalInterfaces: string;
    kpiLinksUp: string;
    kpiHighUtil: string;
    kpiAppliedChanges: string;
    searchPlaceholder: string;
    allRouters: string;
    allAreas: string;
    allVendors: string;
    colRouter: string;
    colInterface: string;
    colArea: string;
    colStatus: string;
    colUtil: string;
    colCurrentCost: string;
    colAction: string;
    editCost: string;
    modalTitle: string;
    newCostLabel: string;
    reasonLabel: string;
    saveConfigLabel: string;
    applyPairLabel: string;
    previewCli: string;
    applyChange: string;
    cancel: string;
    close: string;
    cliPreviewTitle: string;
    postCheckTitle: string;
    historyTitle: string;
    rollbackBtn: string;
    confirmRollbackTitle: string;
    confirmRollbackBody: string;
    confirmRollbackBtn: string;
    viewCli: string;
    noResults: string;
    resetFilters: string;
    changePassword: string;
    exportCsv: string;
    exportPdf: string;
    exportFullReport: string;
    highUtilFilter: string;
    modifiedCostFilter: string;
    latencyAlertsFilter: string;
    addInterface: string;
    colP2pPing: string;
    pingAllP2p: string;
    pingingAll: string;
    pingBtn: string;
    pingModalTitle: string;
  }
> = {
  en: {
    navInterfaces: 'Interfaces',
    navTopology: 'Topology',
    navHistory: 'Change History',
    navInventory: 'Inventory & Pairs',
    navGuide: 'Users & Guide',
    syncAll: 'Sync Telemetry',
    syncing: 'Syncing...',
    dryRunNotice: 'Dry-Run Simulation Mode active — SSH pushes and SNMP/Zabbix/LibreNMS polling are simulated safely.',
    liveModeNotice: 'Live Netmiko SSH Mode active — changes will be pushed to target routers.',
    kpiTotalInterfaces: 'Managed OSPF Links',
    kpiLinksUp: 'Operational Up',
    kpiHighUtil: 'High Utilization (>=75%)',
    kpiAppliedChanges: 'Active Cost Overrides',
    searchPlaceholder: 'Search router, interface, IP, or area...',
    allRouters: 'All Routers',
    allAreas: 'All Areas',
    allVendors: 'All Vendors',
    colRouter: 'Router & Mgmt IP',
    colInterface: 'Interface & Pair',
    colArea: 'OSPF Area',
    colStatus: 'Oper Status',
    colUtil: 'Link Util (In / Out)',
    colCurrentCost: 'Current Cost',
    colAction: 'Action',
    editCost: 'Edit Cost',
    modalTitle: 'Edit OSPF Interface Cost',
    newCostLabel: 'New OSPF Cost (1–65535)',
    reasonLabel: 'Change Reason / Ticket',
    saveConfigLabel: 'Save startup/running config after post-check (write memory / save force / commit)',
    applyPairLabel: 'Apply symmetrically to paired A-End / B-End link',
    previewCli: 'Preview CLI',
    applyChange: 'Apply Change',
    cancel: 'Cancel',
    close: 'Close',
    cliPreviewTitle: 'Rendered Vendor CLI Preview',
    postCheckTitle: 'Post-Check Verification',
    historyTitle: 'OSPF Cost Change History',
    rollbackBtn: 'Rollback',
    confirmRollbackTitle: 'Confirm One-Click Rollback',
    confirmRollbackBody: 'This will push the vendor rollback CLI via SSH to restore the previous OSPF cost on the router.',
    confirmRollbackBtn: 'Confirm Rollback',
    viewCli: 'Inspect CLI',
    noResults: 'No OSPF interfaces match the active filters.',
    resetFilters: 'Reset Filters',
    changePassword: 'Change Password',
    exportCsv: 'Export CSV',
    exportPdf: 'Export PDF',
    exportFullReport: 'Full Report (PDF)',
    highUtilFilter: 'High Util >=75%',
    modifiedCostFilter: 'Modified Cost',
    latencyAlertsFilter: 'Latency Alerts',
    addInterface: 'Add OSPF Interface',
    colP2pPing: '/30 P2P Ping (RTT / Loss)',
    pingAllP2p: 'Ping All /30',
    pingingAll: 'Probing /30...',
    pingBtn: 'Ping /30',
    pingModalTitle: '/30 Point-to-Point Ping & Latency Probe',
  },
  mm: {
    navInterfaces: 'Interfaces များ',
    navTopology: 'Topology မြေပုံ',
    navHistory: 'ပြောင်းလဲမှု မှတ်တမ်း',
    navInventory: 'Router နှင့် Link Pairs',
    navGuide: 'Users နှင့် လမ်းညွှန်',
    syncAll: 'Sync Telemetry',
    syncing: 'Sync လုပ်နေသည်...',
    dryRunNotice: 'Dry-Run Simulation စနစ် ဖွင့်ထားပါသည် — Router အစစ်သို့ SSH မဝင်ဘဲ ဘေးကင်းစွာ စမ်းသပ်နိုင်ပါသည်။',
    liveModeNotice: 'Live Netmiko SSH စနစ် ဖွင့်ထားပါသည် — Router များပေါ်သို့ CLI တိုက်ရိုက်ပို့ပါမည်။',
    kpiTotalInterfaces: 'စီမံထားသော OSPF Link များ',
    kpiLinksUp: 'လက်ရှိ Up ဖြစ်နေသော Link',
    kpiHighUtil: 'Traffic များနေသော Link (>=75%)',
    kpiAppliedChanges: 'ပြင်ဆင်ထားသော Cost များ',
    searchPlaceholder: 'Router, Interface, IP သို့မဟုတ် Area ရှာရန်...',
    allRouters: 'Router အားလုံး',
    allAreas: 'Area အားလုံး',
    allVendors: 'Vendor အားလုံး',
    colRouter: 'Router နှင့် Mgmt IP',
    colInterface: 'Interface နှင့် Pair',
    colArea: 'OSPF Area',
    colStatus: 'Oper Status',
    colUtil: 'Link အသုံးပြုနှုန်း (In / Out)',
    colCurrentCost: 'လက်ရှိ Cost',
    colAction: 'လုပ်ဆောင်ချက်',
    editCost: 'Cost ပြင်ရန်',
    modalTitle: 'OSPF Interface Cost ပြင်ဆင်ရန်',
    newCostLabel: 'OSPF Cost အသစ် (၁ မှ ၆၅၅၃၅)',
    reasonLabel: 'ပြောင်းလဲရသည့် အကြောင်းရင်း',
    saveConfigLabel: 'Post-Check အောင်မြင်ပြီးနောက် Config ကို Save မှတ်မည် (write memory / save / commit)',
    applyPairLabel: 'တစ်ဖက်ခြမ်း Link Pair (A-End / B-End) ပါ Cost အတူတူ ပြောင်းလဲမည်',
    previewCli: 'CLI ကြိုကြည့်ရန်',
    applyChange: 'Change ထည့်သွင်းရန်',
    cancel: 'ပယ်ဖျက်ရန်',
    close: 'ပိတ်ရန်',
    cliPreviewTitle: 'Router သို့ ပို့မည့် Vendor CLI ပုံစံ',
    postCheckTitle: 'Post-Check စစ်ဆေးမှုရလဒ်',
    historyTitle: 'OSPF Cost ပြောင်းလဲမှု မှတ်တမ်းနှင့် Rollback',
    rollbackBtn: 'Rollback ပြန်လုပ်ရန်',
    confirmRollbackTitle: 'Rollback ပြန်လုပ်ရန် အတည်ပြုပါ',
    confirmRollbackBody: 'ယခင် OSPF Cost အဟောင်းသို့ ပြန်ပြောင်းပေးမည့် CLI ကို Router ပေါ်သို့ SSH ဖြင့် ပို့ပါမည်။',
    confirmRollbackBtn: 'Rollback အတည်ပြုမည်',
    viewCli: 'CLI ကြည့်ရန်',
    noResults: 'ရှာဖွေထားသော စစ်ထုတ်မှုနှင့် ကိုက်ညီသည့် OSPF Interface မရှိပါ။',
    resetFilters: 'Filter အားလုံးရှင်းရန်',
    changePassword: 'Password ပြောင်းရန်',
    exportCsv: 'CSV ထုတ်ရန်',
    exportPdf: 'PDF ထုတ်ရန်',
    exportFullReport: 'အစီရင်ခံစာအပြည့် (PDF)',
    highUtilFilter: 'Traffic >=75%',
    modifiedCostFilter: 'ပြင်ထားသော Cost',
    latencyAlertsFilter: 'Ping မကောင်းသော Link',
    addInterface: 'OSPF Interface ထည့်ရန်',
    colP2pPing: '/30 P2P Ping (RTT / Loss)',
    pingAllP2p: 'Ping All /30',
    pingingAll: '/30 စစ်နေသည်...',
    pingBtn: 'Ping /30',
    pingModalTitle: '/30 Point-to-Point Ping နှင့် Latency စစ်ဆေးခြင်း',
  },
};
