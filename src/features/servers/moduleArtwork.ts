import type { LocalGameModule } from "../local/api";
import arkJungleCanopy from "../../assets/module-art/ark-jungle-canopy.jpg";
import conanexilesDesertRuins from "../../assets/module-art/conanexiles-desert-ruins.svg";
import cs2UrbanNight from "../../assets/module-art/cs2-urban-night.jpg";
import dstGothicWoods from "../../assets/module-art/dst-gothic-woods.svg";
import enshroudedVeiledForest from "../../assets/module-art/enshrouded-veiled-forest.svg";
import fabricBlueprintGrid from "../../assets/module-art/fabric-blueprint-grid.svg";
import factorioNodeNetwork from "../../assets/module-art/factorio-node-network.svg";
import gmodSandboxGrid from "../../assets/module-art/gmod-sandbox-grid.svg";
import hllTrenchGrid from "../../assets/module-art/hll-trench-grid.svg";
import minecraftForestAerial from "../../assets/module-art/minecraft-forest-aerial.jpg";
import palworldWildFrontier from "../../assets/module-art/palworld-wild-frontier.svg";
import projectzomboidOverrunTown from "../../assets/module-art/projectzomboid-overrun-town.svg";
import rustWastelandFactory from "../../assets/module-art/rust-wasteland-factory.svg";
import satisfactoryFactoryGrid from "../../assets/module-art/satisfactory-factory-grid.svg";
import sevenDtdBloodMoon from "../../assets/module-art/7dtd-blood-moon.svg";
import serverPlaceholderGrid from "../../assets/module-art/server-placeholder-grid.svg";
import soulmaskJungleTotem from "../../assets/module-art/soulmask-jungle-totem.svg";
import sonsofforestDarkCanopy from "../../assets/module-art/sonsofforest-dark-canopy.svg";
import squadJungleFob from "../../assets/module-art/squad-jungle-fob.svg";
import terrariaUndergroundHex from "../../assets/module-art/terraria-underground-hex.svg";
import tf2IndustrialTrainyard from "../../assets/module-art/tf2-industrial-trainyard.jpg";
import valheimFrostedFjord from "../../assets/module-art/valheim-frosted-fjord.svg";
import cs2Logo from "../../assets/module-logos/cs2-logo.svg";
import fabricLogo from "../../assets/module-logos/fabric-logo.png";
import minecraftLogo from "../../assets/module-logos/minecraft-logo.svg";
import tf2Logo from "../../assets/module-logos/tf2-logo.png";
import arma3TacticalGrid from "../../assets/module-art/arma3-tactical-grid.svg";
import battlebitCombatGrid from "../../assets/module-art/battlebit-combat-grid.svg";
import dayzAbandonedZone from "../../assets/module-art/dayz-abandoned-zone.svg";
import kf2ContainmentBreach from "../../assets/module-art/kf2-containment-breach.svg";
import l4d2DeadCity from "../../assets/module-art/l4d2-dead-city.svg";
import ror2AlienDownpour from "../../assets/module-art/ror2-alien-downpour.svg";
import starboundAlienHorizon from "../../assets/module-art/starbound-alien-horizon.svg";
import unturnedBlockyWasteland from "../../assets/module-art/unturned-blocky-wasteland.svg";

export type ModuleArtwork = {
  src: string;
  alt: string;
  label: string;
  objectPosition?: string;
  markText: string;
  markTheme: "amber" | "cyan" | "emerald" | "red";
  officialLogoSrc?: string;
  officialLogoSourceLabel?: string;
  officialLogoSourceUrl?: string;
  photographerName: string;
  photographerUrl: string;
  sourceLabel: string;
  sourceUrl: string;
  licenseLabel: string;
  licenseUrl: string;
};

const defaultArtwork: ModuleArtwork = {
  src: serverPlaceholderGrid,
  alt: "Angular placeholder illustration for servers without dedicated artwork.",
  label: "Placeholder Visual",
  objectPosition: "center center",
  markText: "SRV",
  markTheme: "cyan",
  photographerName: "Sector Alpha Design System",
  photographerUrl: "https://sector-alpha.net",
  sourceLabel: "Repository Asset",
  sourceUrl: "https://sector-alpha.net",
  licenseLabel: "First-party asset",
  licenseUrl: "https://sector-alpha.net",
};

export function getModuleLogoFallbackText(module: Pick<LocalGameModule, "id"> & { displayName?: string }) {
  const source = (module.displayName ?? module.id).trim();
  const segments = source
    .split(/[^a-zA-Z0-9]+/)
    .map((segment) => segment.trim())
    .filter(Boolean);

  if (segments.length >= 2) {
    return `${segments[0][0]}${segments[1][0]}`.toUpperCase();
  }

  if (segments.length === 1) {
    return segments[0].slice(0, 2).toUpperCase();
  }

  return "GM";
}

const artworkByModuleId: Record<string, ModuleArtwork> = {
  tf2: {
    src: tf2IndustrialTrainyard,
    alt: "Industrial rail yard used as illustrative artwork for a team shooter module.",
    label: "Industrial Ops",
    objectPosition: "center 58%",
    markText: "TF2",
    markTheme: "amber",
    officialLogoSrc: tf2Logo,
    officialLogoSourceLabel: "Wikimedia Commons",
    officialLogoSourceUrl: "https://commons.wikimedia.org/wiki/File:Team-Fortress-2-logo.png",
    photographerName: "Howei Wang",
    photographerUrl: "https://unsplash.com/@howei",
    sourceLabel: "Unsplash",
    sourceUrl: "https://unsplash.com/photos/a-train-yard-with-many-trains-on-the-tracks-jIh6qBs16qo",
    licenseLabel: "Unsplash License",
    licenseUrl: "https://unsplash.com/license",
  },
  cs2server: {
    src: cs2UrbanNight,
    alt: "Urban night street scene used as illustrative artwork for a tactical shooter module.",
    label: "Urban Control",
    objectPosition: "center center",
    markText: "CS2",
    markTheme: "cyan",
    officialLogoSrc: cs2Logo,
    officialLogoSourceLabel: "Wikimedia Commons",
    officialLogoSourceUrl: "https://commons.wikimedia.org/wiki/File:Counter-Strike_vertical_logo_(2023).svg",
    photographerName: "Filip Mroz",
    photographerUrl: "https://unsplash.com/@mroz",
    sourceLabel: "Unsplash",
    sourceUrl: "https://unsplash.com/photos/people-standing-near-lamp-post-and-building-VH7NuUbj104",
    licenseLabel: "Unsplash License",
    licenseUrl: "https://unsplash.com/license",
  },
  "minecraft.vanilla": {
    src: minecraftForestAerial,
    alt: "Aerial forest landscape used as illustrative artwork for a sandbox building module.",
    label: "World Forge",
    objectPosition: "center center",
    markText: "MC",
    markTheme: "emerald",
    officialLogoSrc: minecraftLogo,
    officialLogoSourceLabel: "Wikimedia Commons",
    officialLogoSourceUrl: "https://commons.wikimedia.org/wiki/File:Minecraft_Logo-en.svg",
    photographerName: "pine watt",
    photographerUrl: "https://unsplash.com/@pinewatt",
    sourceLabel: "Unsplash",
    sourceUrl: "https://unsplash.com/photos/aerial-shot-of-forest-2Hzmz15wGik",
    licenseLabel: "Unsplash License",
    licenseUrl: "https://unsplash.com/license",
  },
  "minecraft.fabric": {
    src: fabricBlueprintGrid,
    alt: "Blueprint-style cyan illustration used as first-party artwork for a moddable sandbox building module.",
    label: "Mod Mesh",
    objectPosition: "center center",
    markText: "FAB",
    markTheme: "emerald",
    officialLogoSrc: fabricLogo,
    officialLogoSourceLabel: "FabricMC Community",
    officialLogoSourceUrl: "https://github.com/FabricMC/community/tree/main/media/unascribed",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  "ark.ascended": {
    src: arkJungleCanopy,
    alt: "Dense jungle canopy used as illustrative artwork for a survival module.",
    label: "Survival Frontier",
    objectPosition: "center 52%",
    markText: "ARK",
    markTheme: "red",
    photographerName: "Hidayat Abisena",
    photographerUrl: "https://unsplash.com/@plegmasena",
    sourceLabel: "Unsplash",
    sourceUrl: "https://unsplash.com/photos/green-and-brown-forest--A2IuOZnmHs",
    licenseLabel: "Unsplash License",
    licenseUrl: "https://unsplash.com/license",
  },
  rust: {
    src: rustWastelandFactory,
    alt: "Ruined industrial wasteland with glowing embers, used as first-party artwork for a survival sandbox module.",
    label: "Wasteland",
    objectPosition: "center center",
    markText: "RUST",
    markTheme: "amber",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  valheim: {
    src: valheimFrostedFjord,
    alt: "Aurora over a frozen fjord with stylised Yggdrasil, used as first-party artwork for a Viking survival module.",
    label: "Frosted Fjord",
    objectPosition: "center center",
    markText: "VH",
    markTheme: "cyan",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  palworld: {
    src: palworldWildFrontier,
    alt: "Jungle frontier with creature eye glows, used as first-party artwork for a creature-survival module.",
    label: "Wild Frontier",
    objectPosition: "center center",
    markText: "PAL",
    markTheme: "emerald",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  sevendaystodie: {
    src: sevenDtdBloodMoon,
    alt: "Blood moon over ruined buildings with zombie silhouettes, used as first-party artwork for a zombie survival module.",
    label: "Blood Moon",
    objectPosition: "center center",
    markText: "7DTD",
    markTheme: "red",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  satisfactory: {
    src: satisfactoryFactoryGrid,
    alt: "Factory conveyor grid with assembler modules, used as first-party artwork for an automation building module.",
    label: "Factory Grid",
    objectPosition: "center center",
    markText: "SAT",
    markTheme: "cyan",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  projectzomboid: {
    src: projectzomboidOverrunTown,
    alt: "Overrun suburban street with zombie silhouettes, used as first-party artwork for a zombie survival module.",
    label: "Overrun Town",
    objectPosition: "center center",
    markText: "PZ",
    markTheme: "red",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  conanexiles: {
    src: conanexilesDesertRuins,
    alt: "Desert ruins under a scorching sun, used as first-party artwork for a survival sandbox module.",
    label: "Desert Ruins",
    objectPosition: "center center",
    markText: "CE",
    markTheme: "amber",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  factorio: {
    src: factorioNodeNetwork,
    alt: "Automation node network on a dark grid, used as first-party artwork for a factory automation module.",
    label: "Node Network",
    objectPosition: "center center",
    markText: "FCT",
    markTheme: "amber",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  terraria: {
    src: terrariaUndergroundHex,
    alt: "Blocky underground world with ore glints, used as first-party artwork for a 2D survival module.",
    label: "Underground",
    objectPosition: "center center",
    markText: "TRR",
    markTheme: "amber",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  gmodserver: {
    src: gmodSandboxGrid,
    alt: "Sandbox grid with props and tool beams, used as first-party artwork for a sandbox module.",
    label: "Sandbox",
    objectPosition: "center center",
    markText: "GMOD",
    markTheme: "cyan",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  dstserver: {
    src: dstGothicWoods,
    alt: "Gothic forest at night with twin silhouettes around a campfire, used as first-party artwork for a survival module.",
    label: "Gothic Woods",
    objectPosition: "center center",
    markText: "DST",
    markTheme: "amber",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  hellletlooseserver: {
    src: hllTrenchGrid,
    alt: "Rain-soaked trench landscape under a wartime sky, used as first-party artwork for a WWII tactical module.",
    label: "Front Lines",
    objectPosition: "center center",
    markText: "HLL",
    markTheme: "cyan",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  squadserver: {
    src: squadJungleFob,
    alt: "Night-vision view of a jungle FOB, used as first-party artwork for a military tactical module.",
    label: "FOB",
    objectPosition: "center center",
    markText: "SQD",
    markTheme: "emerald",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  enshrouded: {
    src: enshroudedVeiledForest,
    alt: "Crimson-mist enchanted forest with a veil rift, used as first-party artwork for a survival RPG module.",
    label: "Veiled Forest",
    objectPosition: "center center",
    markText: "ENS",
    markTheme: "red",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  soulmask: {
    src: soulmaskJungleTotem,
    alt: "Dense jungle with a tribal totem and cave entrance, used as first-party artwork for a survival module.",
    label: "Jungle Totem",
    objectPosition: "center center",
    markText: "SM",
    markTheme: "amber",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  sonsoftheforestserver: {
    src: sonsofforestDarkCanopy,
    alt: "Old-growth forest at night with glowing eyes and a cave entrance, used as first-party artwork for a survival horror module.",
    label: "Dark Canopy",
    objectPosition: "center center",
    markText: "SOTF",
    markTheme: "emerald",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  arma3server: {
    src: arma3TacticalGrid,
    alt: "Tactical grid with HUD overlay, helicopter, and FOB, used as first-party artwork for a military simulation module.",
    label: "Tactical Grid",
    objectPosition: "center center",
    markText: "A3",
    markTheme: "cyan",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  battlebitserver: {
    src: battlebitCombatGrid,
    alt: "Blocky low-poly combat zone with tank, soldiers, and amber tactical grid, used as first-party artwork for a low-poly shooter module.",
    label: "Combat Grid",
    objectPosition: "center center",
    markText: "BB",
    markTheme: "amber",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  dayzserver: {
    src: dayzAbandonedZone,
    alt: "Misty abandoned warehouse behind a chain-link fence with conifer treelines, used as first-party artwork for a post-apocalyptic survival module.",
    label: "Abandoned Zone",
    objectPosition: "center center",
    markText: "DZ",
    markTheme: "red",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  kf2server: {
    src: kf2ContainmentBreach,
    alt: "Lab corridor under red emergency lighting with a containment tank, used as first-party artwork for a co-op zombie shooter module.",
    label: "Containment Breach",
    objectPosition: "center center",
    markText: "KF2",
    markTheme: "red",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  l4d2server: {
    src: l4d2DeadCity,
    alt: "Burning city under orange skies with zombie silhouettes on the street, used as first-party artwork for a co-op zombie shooter module.",
    label: "Dead City",
    objectPosition: "center center",
    markText: "L4D2",
    markTheme: "red",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  ror2server: {
    src: ror2AlienDownpour,
    alt: "Alien planet with ringed gas giant and purple rain streaks, used as first-party artwork for an alien rogue-like module.",
    label: "Alien Downpour",
    objectPosition: "center center",
    markText: "ROR2",
    markTheme: "cyan",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  starbound: {
    src: starboundAlienHorizon,
    alt: "Ringed planet over alien crystal terrain with spacecraft, used as first-party artwork for a space exploration sandbox module.",
    label: "Alien Horizon",
    objectPosition: "center center",
    markText: "SB",
    markTheme: "cyan",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
  unturned: {
    src: unturnedBlockyWasteland,
    alt: "Blocky low-poly wasteland with pine trees, a rectangular building, and supply crates, used as first-party artwork for a survival module.",
    label: "Blocky Wasteland",
    objectPosition: "center center",
    markText: "UTD",
    markTheme: "emerald",
    photographerName: "Sector Alpha Design System",
    photographerUrl: "https://sector-alpha.net",
    sourceLabel: "Repository Asset",
    sourceUrl: "https://sector-alpha.net",
    licenseLabel: "First-party asset",
    licenseUrl: "https://sector-alpha.net",
  },
};

// ID aliases — map common LGSM script name variants to existing entries
artworkByModuleId["teamfortress2"] = artworkByModuleId["tf2"];
artworkByModuleId["counterstrike2"] = artworkByModuleId["cs2server"];
artworkByModuleId["counterstrikeglobaloffensive"] = artworkByModuleId["cs2server"];
artworkByModuleId["cssserver"] = artworkByModuleId["cs2server"];
artworkByModuleId["csczserver"] = artworkByModuleId["cs2server"];
artworkByModuleId["csserver"] = artworkByModuleId["cs2server"];
artworkByModuleId["ark"] = artworkByModuleId["ark.ascended"];
artworkByModuleId["arksurvivalascended"] = artworkByModuleId["ark.ascended"];
artworkByModuleId["arma3"] = artworkByModuleId["arma3server"];
artworkByModuleId["l4dserver"] = artworkByModuleId["l4d2server"];
artworkByModuleId["kfserver"] = artworkByModuleId["kf2server"];
artworkByModuleId["dayzarma2epochserver"] = artworkByModuleId["dayzserver"];

const artworkByNamespace: Record<string, ModuleArtwork> = {
  minecraft: artworkByModuleId["minecraft.vanilla"],
  ark: artworkByModuleId["ark.ascended"],
  arma3: artworkByModuleId["arma3server"],
};

export function getModuleArtwork(
  module: Pick<LocalGameModule, "id" | "namespace">,
): ModuleArtwork {
  if (Object.prototype.hasOwnProperty.call(artworkByModuleId, module.id)) {
    return artworkByModuleId[module.id];
  }

  if (module.namespace && Object.prototype.hasOwnProperty.call(artworkByNamespace, module.namespace)) {
    return artworkByNamespace[module.namespace];
  }

  return defaultArtwork;
}
