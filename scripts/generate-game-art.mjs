// SPDX-License-Identifier: GPL-3.0-or-later
// Original SVG scenery by Sector Alpha contributors. No publisher assets.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.join(root, "src/assets/game-art");
const catalog = JSON.parse(fs.readFileSync(path.join(dir, "catalog.json")));
const imported = JSON.parse(fs.readFileSync(path.join(dir, "third-party.json")));
const check = process.argv.includes("--check");
const sha = data => createHash("sha256").update(data).digest("hex");
function scene(id, title) {
  let state = parseInt(sha(id).slice(0, 8), 16);
  const random = (min, max) => { state = (Math.imul(state,1664525)+1013904223)>>>0; return Math.round(min+(max-min)*state/4294967296); };
  const name = (id+" "+title).toLowerCase();
  const category = ({ teamfortress2: "desert", tf2cserver: "industry", tfcserver: "fortress", csserver: "desert" })[id] ?? (/minecraft|terraria|tekkit|core keeper/.test(name) ? "blocks"
    : /space|star|galactic|alien|astroneer|avorion|kerbal|halo|reclaimer|risk of rain/.test(name) ? "orbit"
    : /factory|factorio|satisfactory|foundry|stationeer|engineer/.test(name) ? "industry"
    : /truck|cars|corsa|race|wreck|motor|bikes|trackmania/.test(name) ? "racing"
    : /medieval|conan|mount|chivalry|bannerlord|mordhau|life is feudal|valheim|vintage/.test(name) ? "fortress"
    : /forest|surviv|ark|rust|palworld|soulmask|jungle|isle|dragon|dinosaur|reign|wild|asca|aska|dayz/.test(name) ? "forest"
    : /zombie|dead|half.life|counter|fortress|arma|battle|squad|call of|quake|insurg|war|fear|killing|pavlov|honor|strike/.test(name) ? "city"
    : /mumble|teamspeak|proxy|bungee|velocity|waterfall|headless/.test(name) ? "network" : ["forest","orbit","fortress","industry","city"][random(0,4)]);
  const palettes = {blocks:["#163e50","#43afaf","#daae69"],orbit:["#171d46","#568dbb","#df927c"],industry:["#132d3a","#52a6b2","#e2b365"],racing:["#193440","#528e9a","#ef9876"],fortress:["#1b3446","#68a3af","#d5b774"],forest:["#143836","#58a19a","#b7d188"],city:["#1b2d3e","#508994","#ddae7b"],network:["#132d42","#41a7b3","#80d2c3"]};
  const scenePalettes = [
    ["#183b49","#57969b","#d6bc7e"], ["#342b3a","#9a6f82","#e9bb94"],
    ["#233b34","#709e75","#dbd79c"], ["#3e3031","#bc876c","#f2cd8c"],
    ["#242d4a","#748daf","#c9cfe4"], ["#153f45","#5aa9a0","#e6c17d"],
  ];
  const [bg, mid, light] = category === "desert" ? ["#49302c","#c18a61","#efc98c"]
    : random(0,2) ? scenePalettes[random(0,scenePalettes.length-1)] : palettes[category];
  let shapes = "";
  const sunX=random(840,1430), sunY=random(120,280);
  shapes += '<circle cx="'+sunX+'" cy="'+sunY+'" r="'+random(40,90)+'" fill="'+light+'" opacity=".8"/>';
  for(let layer=0;layer<3;layer++) {
    let points="0,900 0,"+(420+layer*115);
    for(let x=0;x<=1700;x+=random(85,170))points+=" "+x+","+(random(300,490)+layer*110);
    shapes+='<polygon points="'+points+' 1600,900" fill="'+[mid,bg,"#081e29"][layer]+'" opacity="'+[.45,.8,1][layer]+'"/>';
  }
  const rect=(x,y,w,h,fill)=>'<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" fill="'+fill+'"/>';
  if(category==="desert") {
    for(let i=0;i<9;i++){
      const x=random(80,1550), y=random(420,620), w=random(60,180), h=random(70,220);
      shapes+='<path d="M'+x+','+y+' l'+w*.12+',-'+h*.7+' '+w*.2+',-'+h*.3+' h'+w*.36+' l'+w*.2+','+h*.3+' '+w*.12+','+h*.7+' Z" fill="'+(i%2?bg:mid)+'"/>';
      shapes+='<path d="M'+x+','+(y-h*.4)+' h'+w+'" stroke="'+light+'" opacity=".25" stroke-width="4"/>';
    }
    shapes+='<path d="M0,780 Q400,610 850,770 T1600,700 V900 H0Z" fill="'+bg+'"/><path d="M0,830 H1600 M0,860 H1600" stroke="'+light+'" opacity=".25" stroke-width="4"/>';
  } else if(category==="forest") {
    for(let i=0;i<24;i++){const x=random(0,1640),y=random(410,700),h=random(110,300);shapes+=rect(x-4,y,8,h*.8,"#0a2428")+'<path d="M'+x+','+(y-h)+' l-'+h*.25+','+h*.8+' h'+h*.5+' Z M'+x+','+(y-h*.7)+' l-'+h*.32+','+h*.8+' h'+h*.64+' Z" fill="'+(i%2?mid:"#0d3032")+'"/>';}
    shapes+='<path d="M'+random(850,1200)+',540 Q600,670 '+random(400,800)+',900 H1100 Q950,660 1260,540Z" fill="'+mid+'" opacity=".45"/>';
  } else if(category==="orbit") {
    for(let i=0;i<90;i++)shapes+='<circle cx="'+random(10,1590)+'" cy="'+random(10,490)+'" r="'+random(1,3)+'" fill="#cde4ed" opacity=".'+random(3,9)+'"/>';
    const x=random(850,1350),y=random(180,340);
    shapes+='<circle cx="'+x+'" cy="'+y+'" r="'+random(90,170)+'" fill="'+mid+'"/><ellipse cx="'+x+'" cy="'+y+'" rx="245" ry="35" fill="none" stroke="'+light+'" stroke-width="13" opacity=".45" transform="rotate(-22 '+x+' '+y+')"/>';
    for(let i=0;i<7;i++){const x=random(300,1550),y=random(550,850),h=random(35,150);shapes+='<path d="M'+x+','+y+' l-20,-'+h+' 35,-40 25,'+h+' Z" fill="'+mid+'" opacity=".8"/>';}
  } else if(category==="city"||category==="industry") {
    for(let i=0;i<17;i++){const x=i*105+random(-20,20),h=random(100,370),y=650-h;
      shapes+=rect(x,y,random(55,100),h,"#0a222e");
      for(let j=0;j<4;j++)for(let k=0;k<5;k++)if(random(0,2))shapes+=rect(x+12+j*16,y+18+k*40,6,12,mid);
      if(category==="industry"&&i%3===0)shapes+=rect(x+15,y-110,16,110,bg)+'<path d="M'+(x+23)+','+(y-110)+' q-55,-80 30,-120" stroke="'+mid+'" stroke-width="24" opacity=".25" fill="none"/>';
    }
    shapes+='<path d="M0,780 H1600 M0,820 H1600" stroke="'+mid+'" stroke-width="3" opacity=".4"/>';
  } else if(category==="blocks") {
    for(let i=0;i<28;i++){const x=i*60,y=Math.floor(random(420,630)/40)*40;shapes+=rect(x,y,60,900-y,"#173637")+rect(x,y,60,20,mid);}
    for(let i=0;i<10;i++){const x=random(20,1550),y=random(290,420);shapes+=rect(x,y,22,150,"#31423c")+rect(x-45,y-50,115,60,mid)+rect(x-20,y-80,70,30,mid);}
    for(let i=0;i<22;i++)shapes+=rect(random(0,79)*20,random(35,43)*20,20,20,i%2?light:mid);
  } else if(category==="fortress") {
    const x=random(680,960),y=random(370,460);
    shapes+=rect(x,y,330,240,"#132f38");
    for(let i=0;i<3;i++){const tx=x-50+i*190;shapes+=rect(tx,y-100,80,340,"#193c43")+'<path d="M'+(tx-15)+','+(y-100)+' l55,-95 55,95Z" fill="'+mid+'"/>';shapes+=rect(tx+30,y-25,18,45,light);}
    shapes+='<path d="M'+(x+140)+',610 v-80 a35,35 0 0 1 70,0 v80" fill="#081f2b"/>';
  } else if(category==="racing") {
    const x=random(550,1050);
    shapes+='<path d="M'+x+',450 L1600,900 H0Z" fill="#12222d"/><path d="M'+x+',460 L300,900 M'+x+',460 L1300,900" stroke="'+mid+'" stroke-width="12"/><path d="M'+x+',470 L800,900" stroke="'+light+'" stroke-width="8" stroke-dasharray="20 26"/>';
    for(let i=0;i<7;i++)shapes+=rect(i*240,random(330,440),7,160,mid);
  } else {
    for(let i=0;i<18;i++){const x=random(80,1520),y=random(220,740);shapes+='<path d="M800,450 L'+x+','+y+'" stroke="'+mid+'" opacity=".35" stroke-width="3"/><circle cx="'+x+'" cy="'+y+'" r="'+random(12,35)+'" fill="'+(i%3?bg:mid)+'" stroke="'+light+'" stroke-width="3"/>';}
  }
  return {category, svg:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900"><defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="'+bg+'"/><stop offset="1" stop-color="'+mid+'"/></linearGradient><linearGradient id="shade"><stop stop-color="#061622" stop-opacity=".6"/><stop offset="1" stop-color="#061622" stop-opacity="0"/></linearGradient></defs><rect width="1600" height="900" fill="url(#sky)"/>'+shapes+'<rect width="1600" height="900" fill="url(#shade)"/></svg>\n'};
}
function write(file,data) {
  const target=path.join(dir,file);
  if(check){if(!fs.existsSync(target)||!fs.readFileSync(target).equals(Buffer.from(data)))throw Error("Regenerate artwork: "+file);}
  else fs.writeFileSync(target,data);
}
const helpers = new Set(["factorio", "minecraft.jardownload", "minecraft.properties_config", "minecraft.papermc", "terraria.common"]);
const runtime = path.join(root, "src-tauri/resources/runtime/AlphaGSM/src");
if (fs.existsSync(path.join(runtime, "gamemodules"))) {
  const aliases = JSON.parse(fs.readFileSync(path.join(runtime, "server/module_aliases.json")));
  const folder = path.join(runtime, "gamemodules");
  function walk(dir) { return fs.readdirSync(dir, {withFileTypes:true}).flatMap(e => e.isDirectory() && e.name !== "__pycache__" ? walk(path.join(dir,e.name)) : e.isFile() && e.name.endsWith(".py") ? [path.join(dir,e.name)] : []); }
  const files=walk(folder), relative=f=>path.relative(folder,f).split(path.sep);
  const packages=files.filter(f=>path.basename(f)==="__init__.py").map(f=>relative(f).slice(0,-1).join(".")).filter(id=>!(id in aliases.namespace_defaults));
  for(const file of files) {
    const parts=relative(file), init=path.basename(file)==="__init__.py";
    const id=init?parts.slice(0,-1).join("."):parts.join(".").slice(0,-3);
    if(init && id in aliases.namespace_defaults)continue;
    if(!init && path.basename(file)==="main.py" && parts.length===2)continue;
    if(packages.some(p=>id.startsWith(p+".")||(!init&&id===p)))continue;
    if(helpers.has(id)||fs.readFileSync(file,"utf8").includes("ALIAS_TARGET ="))continue;
    if(!Object.hasOwn(catalog.games,id))throw Error("New runtime game needs artwork: "+id);
  }
  for(const [alias,id] of Object.entries({...aliases.aliases,...aliases.namespace_defaults})) {
    if(!catalog.games[id]?.aliases.includes(alias))throw Error("Artwork alias needs review: "+alias);
  }
}
for (const id of Object.keys(imported)) {
  if (!Object.hasOwn(catalog.games, id)) throw Error("Artwork for unknown game: " + id);
}
const manifest={};
for(const [id, game] of Object.entries(catalog.games)) {
  if(imported[id]) {
    const record=imported[id];
    if(sha(fs.readFileSync(path.join(dir,record.file)))!==record.sha256)throw Error("Imported artwork changed: "+id);
    manifest[id]={title:game.title,...record,kind:"game"};
  }else{
    const {category,svg}=scene(id,game.title),file=id+".svg";
    write(file,svg);
    manifest[id]={title:game.title,file,kind:"original",category,creator:"Sector Alpha contributors",license:"GPL-3.0-or-later",licenseUrl:"https://www.gnu.org/licenses/gpl-3.0.html",source:"https://github.com/SectorAlpha/alphagsm-desktop/blob/HEAD/scripts/generate-game-art.mjs",sha256:sha(svg),modifications:"Original vector illustration. No publisher assets."};
  }
}
write("urls.ts", "// Generated by scripts/generate-game-art.mjs.\n"
  + Object.values(manifest).map((r,i)=>'import art'+i+' from "./'+r.file+'";').join("\n")
  + "\nexport const gameArtworkUrls: Record<string, string> = {\n"
  + Object.values(manifest).map((r,i)=>JSON.stringify(r.file)+': art'+i+',').join("\n")
  + "\n};\n");
const unique=new Set(Object.values(manifest).map(r=>r.sha256));
if(unique.size!==Object.keys(manifest).length)throw Error("Two games share identical artwork");
const allAliases=new Set();
for(const [id,game] of Object.entries(catalog.games))for(const alias of game.aliases){
  if(allAliases.has(alias)||Object.hasOwn(catalog.games,alias))throw Error("Ambiguous artwork alias: "+alias);
  allAliases.add(alias);
}
write("manifest.json",JSON.stringify(manifest,null,2)+"\n");
const logos=JSON.parse(fs.readFileSync(path.join(root,"src/assets/module-logos/manifest.json")));
for(const [id,logo] of Object.entries(logos)){
  if(!catalog.games[id])throw Error("Logo for unknown game: "+id);
  if(sha(fs.readFileSync(path.join(root,"src/assets/module-logos",logo.file)))!==logo.sha256)throw Error("Game logo changed: "+id);
}
// Keep the public rights inventory aligned with the files the application loads.
const policies = JSON.parse(fs.readFileSync(path.join(root, "docs/legal/game-media-policies.json")));
for (const id of Object.keys(policies)) {
  if (!Object.hasOwn(catalog.games, id)) throw Error("Policy for unknown game: " + id);
}
const rows = [["Module", "Game", "Background", "Background terms", "Image source", "Logo", "Logo basis", "Logo source", "Policy source", "Scope of policy check"]];
for (const [id, art] of Object.entries(manifest)) {
  const logo = logos[id];
  const policy = policies[id];
  rows.push([id, art.title, art.kind === "game" ? art.file : "Original illustration", art.license, art.source,
    logo?.file ?? "Plain title", logo?.license ?? "", logo?.source ?? "", policy?.source ?? "",
    policy?.reason ?? "No general policy verified. Only the listed file records apply."]);
}
const csv = rows.map(row => row.map(value => '"' + value.replaceAll('"', '""') + '"').join(",")).join("\n");
write("../../../docs/legal/game-media.csv", csv + "\n");
const logoFiles = [...new Set(Object.values(logos).map(logo => logo.file))];
write("logoUrls.ts", "// Generated by scripts/generate-game-art.mjs.\n"
  + logoFiles.map((file, i) => 'import logo' + i + ' from "../module-logos/' + file + '";').join("\n")
  + "\nexport const logoUrls: Record<string, string> = {\n"
  + logoFiles.map((file, i) => JSON.stringify(file) + ': logo' + i + ',').join("\n")
  + "\n};\n");
const notices = [
  "AlphaGSM game artwork. Game names identify compatibility. No publisher endorsement.",
  "AlphaGSM is an unofficial Minecraft tool. Mojang and Microsoft do not sponsor, approve or endorse it.",
  "Bohemia Interactive, ARMA, DAYZ and their logos are trademarks of Bohemia Interactive a.s. AlphaGSM is independent and unaffiliated.",
  "PD-textlogo is Wikimedia Commons’ classification of simple lettering or shapes. It is not publisher permission or a grant of trademark rights.",
  "Original illustrations by Sector Alpha contributors, GPL-3.0-or-later.",
  "Game logos identify supported games. Trademarks remain with their owners. AlphaGSM is independent and no publisher endorsement is implied.",
  ...Object.entries(logos).map(([id,r])=>id+" logo — "+r.creator+"\n"+r.source+"\n"+r.copyright+"\n"+r.license+(r.licenseUrl ? " — "+r.licenseUrl : "")+"\n"+r.usage),
  ...Object.entries(manifest).filter(([,r])=>r.kind==="game").map(([id,r])=>id+" — "+r.creator+"\n"+r.source+"\n"+r.license+" — "+r.licenseUrl+"\n"+r.modifications),
  "The original image files are supplied unmodified in src/assets/game-art with the source distribution.",
  "The Xonotic image is distributed using the GPLv3 option of its GPL-2.0-or-later grant.",
  ...["LICENSE", ...fs.readdirSync(path.join(root,"docs/legal/licenses")).filter(f=>f.endsWith(".txt")).sort().map(f=>"docs/legal/licenses/"+f)].map(f=>fs.readFileSync(path.join(root,f),"utf8")),
].join("\n\n");
write("NOTICES.txt", notices+"\n");
console.log((check?"Verified ":"Generated ")+Object.keys(manifest).length+" distinct game defaults.");
