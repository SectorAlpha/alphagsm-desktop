import type { WindowsTerrariaSetupReport } from "./windowsTerrariaApi";

export const windowsSupportMissing: WindowsTerrariaSetupReport = {
  platform: "windows", applicable: true, status: "missing", prerequisiteId: "terraria-windows",
  name: "Microsoft Visual C++ 2010 SP1 (x86)", message: "Install the next Microsoft support package before starting Terraria.",
  officialUrl: "https://www.microsoft.com/", canInstall: true,
  requirements: [
    {id:"vc2010-sp1-x86",name:"Microsoft Visual C++ 2010 SP1 (x86)",status:"missing",message:"This package needs installation.",officialUrl:"https://www.microsoft.com/"},
    {id:"directx-june2010-x86",name:"DirectX June 2010 (x86)",status:"missing",message:"This package needs installation.",officialUrl:"https://www.microsoft.com/"},
    {id:"xna-framework40-x86",name:"Microsoft XNA Framework 4.0 Refresh (x86)",status:"missing",message:"This package needs installation.",officialUrl:"https://www.microsoft.com/"},
  ],
};

export const windowsSupportReady: WindowsTerrariaSetupReport = {
  ...windowsSupportMissing,status:"ready",canInstall:false,
  requirements:windowsSupportMissing.requirements.map((entry)=>({...entry,status:"ready"})),
};
export const windowsSupportNotRequired: WindowsTerrariaSetupReport = {
  ...windowsSupportReady,platform:"other",applicable:false,requirements:[],
};
