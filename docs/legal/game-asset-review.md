# Game artwork permission follow-up

Reviewed 15 December 2026. This is a targeted follow-up to the existing catalogue review, not a completed rights audit of every AlphaGSM module. A missing clearance means that this review has not established the required permission; it does not mean that a game can never have usable artwork.

## Three additional usable game screenshots

These files have an explicit public-domain dedication or a licence allowing redistribution and commercial reuse. The permission applies to the named file. It does not automatically cover a game's other artwork, logos, music, maps, or extracted assets.

| Canonical module | Exact file and author | Licence and evidence | Distribution conditions |
| --- | --- | --- | --- |
| `solserver` | [Soldat v1.7 killed.png](https://commons.wikimedia.org/wiki/File:Soldat_v1.7_killed.png), 1920 × 1080; Transhuman Design | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The file record identifies the screenshot and author; the official [OpenSoldat base-content repository](https://github.com/opensoldat/base) explicitly licenses game content under CC BY 4.0, separately from the engine's MIT licence. | Credit Transhuman Design, link the file source and licence, and state modifications. Preserve any relevant notices. Do not imply endorsement. |
| `alienarenaserver` | [CodeRED Alien Arena specular.jpg](https://commons.wikimedia.org/wiki/File:CodeRED_Alien_Arena_specular.jpg), 1360 × 768; COR Entertainment | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) on the file record, with a successful licence review dated 1 January 2012. The [archived publisher media page](https://web.archive.org/web/20110703080843/http://red.planetarena.org/media.html) separately states: “Alien Arena Screenshots released into Public Domain”. | Attribution is retained for provenance. This screenshot-specific grant is distinct from the restrictive licence for Alien Arena's packaged game data. |
| `seserver` | [Space Engineers 1.jpg](https://commons.wikimedia.org/wiki/File:Space_Engineers_1.jpg), 1100 × 618; KEEN SWH LTD | [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/). The file record confirms copyright-holder permission through Wikimedia VRT ticket **2014040410010153**, originally sourced from the official game's pictures page. The underlying correspondence is private to Wikimedia's trusted volunteers. | Credit KEEN SWH LTD, link the source and licence, and state modifications. Keep adaptations of this image under the same or a compatible licence. Do not imply endorsement. |

Keep these image licences separate from the application's GPL-3.0-or-later notice. Retain the image attribution and licence links in source distributions and in accessible credits accompanying installers. An image's share-alike requirement concerns adaptations of that image; do not label the image solely with the application's software licence. The original downloaded files are unchanged. If later cropped, recoloured, or otherwise edited, update their modification notices and preserve the applicable image licence.

The [file manifest](../../src/assets/game-art/third-party.json) contains provenance and hashes. Credits are also available offline.

| File | SHA-256 of original downloaded bytes |
| --- | --- |
| `soldat.png` | `fea9624ae38d9e1df33cb568e5549d44dcc641ec2feaaa16f201ea482e2e8b15` |
| `alien-arena.jpg` | `b81ac9bcc1814edc12960860a304b7d045eb69504c9a43ba2a902bee2c508489` |
| `space-engineers.jpg` | `d28d0b7fc28cd71fe495235a63cbd18b63aed74c885f41c5c009d199c4d095e7` |

Direct original downloads: [Soldat](https://upload.wikimedia.org/wikipedia/commons/1/12/Soldat_v1.7_killed.png), [Alien Arena](https://upload.wikimedia.org/wikipedia/commons/0/0e/CodeRED_Alien_Arena_specular.jpg), [Space Engineers](https://upload.wikimedia.org/wikipedia/commons/d/dc/Space_Engineers_1.jpg).

## Additional sources checked

| Game or service | Finding | Consequence for this integration |
| --- | --- | --- |
| Warfork (`wfserver`) | The official [assets README](https://github.com/TeamForbiddenLLC/warfork-qfusion/blob/master/assets/README.md) warns that the development assets contain mixed licences, even licence claims in commits can be wrong, and the current Steam release's **Credits → View License** is the authoritative reviewed inventory. The engine's GPL licence does not clear these assets. | No Warfork image cleared here. Examine the release's actual per-file inventory before selecting an image or rendering a screenshot. |
| Alien Arena, other assets | The official [repository copyright section](https://github.com/alienarena/alienarena#readme) permits distribution of game data as a whole for use with Alien Arena but restricts distributing individual portions without consent. | Use the specifically released screenshot above. Do not extract arbitrary models, textures, or logo files under an assumed GPL licence. |
| SCP: Secret Laboratory (`scpslserver`) | The official [EULA](https://scpslgame.com/EULA.pdf) says most assets are CC BY-SA 3.0 but identifies differently licensed third-party exceptions and directs readers to the installation's `license.txt`. Commons carries [official screenshot candidates](https://commons.wikimedia.org/wiki/Category:Screenshots_of_SCP:_Secret_Laboratory), but the two reviewed official-image pages still show **licence review needed**, deriving their claim from a general SCP-content statement. | Promising candidate requiring the actual release inventory and selected-image check. The majority-assets statement alone does not clear every visible element in an arbitrary screenshot or Steam capsule. |
| Mumble (`mumbleserver`) | The [Commons SVG file record](https://commons.wikimedia.org/wiki/File:Icons_mumble.svg) records a BSD licence. The [official forum clarification](https://forums.mumble.info/topic/1164-solved-ios-app-icon-usage-rights/) explicitly confirms BSD coverage for the iOS app logo. The official [core licence](https://github.com/mumble-voip/mumble/blob/master/LICENSE) is BSD-style. | The bundled logo uses its own upstream BSD notice. The service screenshot has separate CC0 terms. |
| Factorio (`factorio`) | The official [press kit](https://www.factorio.com/support/press-kit) welcomes website/channel coverage and offers website artwork; the downloadable archive is described for press purposes. | The permission has a coverage context; this review has not established a general grant to redistribute the images inside game-server-management software and its commercial forks. The separate, verified screenshot grant below applies to the selected file. |
| Bohemia titles, including Arma and DayZ | The official [game-content rules](https://portal.bohemia.net/community/game-content-usage-rules) allow screenshots/videos on websites, constrain commercial use, prohibit redistribution of extracted game files, and discuss independently created utilities. Individual [DayZ terms](https://portal.bohemia.net/community/licenses/dayz-end-user-license) similarly allow footage sharing with conditions. | Do not silently treat website footage permission as an unrestricted image licence for a packaged desktop application. A mod's separate assets need their own clearance as well. |
| RimWorld Together (`rimworldtogetherserver`) | The official [RimWorld EULA](https://store.steampowered.com/eula/294100_eula_1) restricts sharing parts of the game and applies conditions to derivative content. The [Together repository licence](https://github.com/RimWorld-Together/Rimworld-Together/blob/development/LICENSE) is CC BY-NC-ND 4.0 and does not establish rights to the underlying RimWorld imagery. | No new image cleared. A mod's source licence does not license the underlying game's artwork. |

## Further file-specific grants

| Entry | Evidence | Conditions |
| --- | --- | --- |
| Minecraft variants | [Xbox México’s original tutorial](https://www.youtube.com/watch?v=T1Ua2SVUhYw), [Commons licence review](https://commons.wikimedia.org/wiki/File:Xbox_Masterclass_%E2%80%93_TIPS_y_consejos_para_ser_un_experto_en_Minecraft.webm#Licensing), [scope of permitted depictions](https://commons.wikimedia.org/wiki/Commons:Minecraft) | CC BY 3.0 for the nine listed stills. Retain Xbox México credit, tutorial title and source, licence and change notes. The [Minecraft usage guidelines](https://www.minecraft.net/en-us/usage-guidelines) inform the non-affiliation notice and ordinary type. |
| Factorio | [Space Age Gleba screenshot](https://commons.wikimedia.org/wiki/File:Factorio_Space_Age_Gleba_Screenshot.jpg), Wikimedia VRT 2025020610008476 | Wube Software, CC BY-SA 4.0. This depicts expansion content. |
| Mumble | [Mumble 1.3.0 screenshot](https://commons.wikimedia.org/wiki/File:Mumble-1.3.0-lite.png) | Davide Beatrici, CC0. The image depicts the voice client. |
| Blade Symphony | [Phalanx tranquillity](https://commons.wikimedia.org/wiki/File:Blade_Symphony_-_Phalanx_tranquillity.jpg), VRT 2015013010020801 | Blade Symphony by Puny Human, CC BY-SA 3.0. |
| Killing Floor | [Departed](https://commons.wikimedia.org/wiki/File:Killing_Floor_Departedscreenshot03.jpg), VRT 2011071210018925 | Tripwire Interactive, CC BY-SA 3.0. No extension to Killing Floor 2. |
| Red Orchestra | [Reichstag](https://commons.wikimedia.org/wiki/File:Red_Orchestra_Kp3.jpg), VRT 2008022010019148 | Tripwire Interactive, CC BY 3.0. |
| Nuclear Dawn | [Coast environment](https://commons.wikimedia.org/wiki/File:Nuclear_Dawn_-_Coast_Environment_01.jpg) identifies the free subset of the [2013 fansite kit](https://www.webcitation.org/6GiHGPJcM) | Nuclear Dawn by InterWave Studios, CC BY-SA 3.0. Only the specified subset has this grant. |

## Coverage limits

The [public inventory](game-media.csv) covers every module. Entries with no applicable evidence use ordinary text and independently created imagery. A search miss is inconclusive. Avoid substituting a similarly named game or assuming engine source terms, press downloads or CDN availability clear game art. Each new image needs a file-specific review.
