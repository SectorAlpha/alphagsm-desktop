# Game logo review

Reviewed 15 December 2026 for alphagsm-desktop, an independent GPL-3.0-or-later game-server management app. The catalogue uses 37 different identifying files for 38 entries. Six files have an explicit upstream licence. The other 31 are Commons simple-text or geometric marks subject to the qualified assessment below. It does not clear every publisher represented by the 250-entry game catalog. Background-art permissions remain recorded separately in [Game artwork](game-artwork.md).

Logos can identify the game being managed without becoming AlphaGSM branding. Open-source distribution does not itself grant permission to copy publisher artwork. Copyright permission, trademark use and compliance with any applicable contractual terms are separate questions.

## Identifying supported games

Trademark ownership is not a blanket prohibition on referring to the owner's actual products. The UK [Trade Marks Act 1994, section 11(2)(c)](https://www.legislation.gov.uk/ukpga/1994/26/section/11) permits identifying or referring to the proprietor's goods or services, subject to honest commercial practices. The US Ninth Circuit's [Toyota v. Tabari decision](https://cdn.ca9.uscourts.gov/datastore/opinions/2010/07/08/07-55344.pdf) examines whether the product can readily be identified without the mark, whether the use exceeds what is needed, and whether it suggests sponsorship or endorsement. That decision concerns its own jurisdiction and facts; it is not universal permission for decorative logos.

For this app, the reasonable reference-use position is to show an accurate game logo inside that game's card or operations page, alongside its name, with AlphaGSM's identity clearly separate. Preserve the logo's proportions and avoid using publisher marks as the app icon, product identity or claims of partnership. Keep a notice that game names and marks belong to their owners and that AlphaGSM is independent. This is an assessment of the intended use, not a publisher licence or a legal guarantee. A large decorative logo has a weaker necessity argument than a restrained identifying mark.

## Existing prototype files

| File | Evidence | Assessment |
| --- | --- | --- |
| `module-logos/fabric-logo.png` | FabricMC's [unascribed README](https://github.com/FabricMC/community/blob/d4c2cf45bf0e4763b06826704b49552777a51ab9/media/unascribed/README.md) explicitly dedicates the directory's works to CC0; its [licence](https://github.com/FabricMC/community/blob/d4c2cf45bf0e4763b06826704b49552777a51ab9/media/unascribed/LICENSE.md) is CC0-1.0. The [exact upstream PNG](https://raw.githubusercontent.com/FabricMC/community/d4c2cf45bf0e4763b06826704b49552777a51ab9/media/unascribed/png/fabric.png) is included. Creator: unascribed. | Explicit copyright reuse basis, including redistribution in this app. The earlier inventory's uncertainty about Fabric's website-wide noncommercial terms is resolved by this specific upstream grant. CC0 does not grant trademark rights. Use to identify Fabric support. |
| `module-logos/tf2-logo.png` | The [exact Commons file record](https://commons.wikimedia.org/wiki/File:Team-Fortress-2-logo.png) classifies it as PD-textlogo and expressly flags trademark rights. [Valve's legal page](https://store.steampowered.com/legal/trademark_policy) identifies Team Fortress and its logo as Valve marks. | Reasonable candidate for restrained identification, based on the recorded copyright classification and the reference-use assessment above. Commons' classification is not a Valve copyright licence or a worldwide ruling. No express Valve grant for bundling this game logo in a management app was established. |
| `module-logos/cs2-logo.svg` | The [exact Commons file record](https://commons.wikimedia.org/wiki/File:Counter-Strike_vertical_logo_(2023).svg) classifies it as PD-textlogo and points to Valve's original SVG. Valve's legal page identifies Counter-Strike and its logo as marks. | Same qualified basis as TF2. This is the Counter-Strike series wordmark used since 2023; label the actual game accurately. Do not describe it as expressly licensed by Valve or assume it clears other Valve artwork. |
| `module-logos/minecraft-logo.svg` | Commons' PD-textlogo classification addresses copyright originality, while Mojang's [current Usage Guidelines](https://www.minecraft.net/en-us/usage-guidelines) govern its published brand allowances. | No explicit permission for a stylized logo in this app was established. Use the ordinary-text game name while this remains unresolved. The guidelines allow honest secondary descriptive naming, prohibit incorporating brand/assets into related branding, require an independence disclaimer, and treat freely shared work as commercial use. Their specific stylized-logo prohibition appears under publication covers; it should not be misquoted as a universal app-logo ban. The guidelines also acknowledge applicable legal exceptions. |

Valve's Steam branding guidelines govern the Steam brand and do not by themselves license TF2 or Counter-Strike logos. A publicly downloadable publisher file also does not establish redistribution permission. The TF2 and Counter-Strike conclusion above deliberately distinguishes an arguable lawful reference from an express permission grant.

## Additional logos with explicit upstream copyright terms

These are stronger candidates than an unlicensed marketing download. Preserve their own terms and credits when imported; the app's GPL notice must not relabel them. Record the selected file's hash and any changes in the asset inventory.

| Module | Exact upstream asset and evidence | Copyright terms and credit |
| --- | --- | --- |
| `mumbleserver` | [Mumble SVG](https://raw.githubusercontent.com/mumble-voip/mumble/db58a0fda9aab93c04d7db8f3d2f8ef77f2b5226/icons/mumble.svg); its embedded metadata names Martin Skilnand and BSD. [Project licence](https://github.com/mumble-voip/mumble/blob/db58a0fda9aab93c04d7db8f3d2f8ef77f2b5226/LICENSE). | BSD-3-Clause. Credit Martin Skilnand / Mumble team and preserve the project copyright notice, conditions and disclaimer in source and binary documentation. No endorsement claim. |
| `twserver` | [Teeworlds logo PNG](https://raw.githubusercontent.com/teeworlds/teeworlds/5d682733e482950f686663c129adc4b751c8d790/datasrc/ui/gui_logo.png); [licence](https://github.com/teeworlds/teeworlds/blob/5d682733e482950f686663c129adc4b751c8d790/license.txt) expressly covers `data` and `datasrc`, except the separately licensed font. | CC-BY-SA-3.0. Credit the Teeworlds content contributors listed in that licence, link source and terms, record changes, and preserve share-alike for adaptations. The logo file is covered by the content grant rather than the code's zlib licence. |
| `xntserver` | [Xonotic logo PNG](https://raw.githubusercontent.com/xonotic/xonotic/70aa89e8e3a63043e3916c80dcf465936df4b625/misc/logos/xonotic_logo.png) and [editable icon SVG](https://raw.githubusercontent.com/xonotic/xonotic/70aa89e8e3a63043e3916c80dcf465936df4b625/misc/logos/xonotic_icon.svg); [current COPYING](https://github.com/xonotic/xonotic/blob/70aa89e8e3a63043e3916c80dcf465936df4b625/COPYING). | GPL-3.0-or-later for current in-scope project source. Credit Team Xonotic, preserve notices and supply corresponding preferred editable source for whichever asset is distributed. Historical Commons copies list GPL-2.0-or-later; do not silently substitute that older label for this current upstream snapshot. |
| `ss14server` | [SS14 logo PNG](https://raw.githubusercontent.com/space-wizards/space-station-14/9e604668984f703b19bf58ac2cd30854cd743a86/Resources/Textures/Logo/logo.png) and [SVG](https://raw.githubusercontent.com/space-wizards/space-station-14/9e604668984f703b19bf58ac2cd30854cd743a86/Resources/Textures/Logo/logo.svg); [specific attribution manifest](https://github.com/space-wizards/space-station-14/blob/9e604668984f703b19bf58ac2cd30854cd743a86/Resources/Textures/Logo/attribution.yml) references [upstream PR 44473](https://github.com/space-wizards/space-station-14/pull/44473/). | CC-BY-SA-4.0, by AftrLite. Credit AftrLite, link source and terms, record changes, and preserve share-alike for adaptations. This differs from the CC0 lobby background already bundled; the project's MIT code licence does not replace the logo's specific grant. |

The CC and BSD grants above provide actual copyright permissions for copying and redistribution. Their existence does not imply project sponsorship or a separate trademark licence. Use each logo only for its corresponding product. For an unchanged bundled image, ordinary CSS fitting is presentation; record cropping, recolouring or other edits as changes and review the applicable adaptation terms.


## Additional file checks

The Waterfall droplet uses Google's [Apache-2.0 Material Design water icon](https://github.com/Templarian/MaterialDesign/blob/2424e748e0cc63ab7b9c095a099b9fe239b737c0/svg/water.svg). It matches the shape in [PaperMC’s Waterfall artwork](https://github.com/PaperMC/website/blob/25ea949ed3d56d2aa6ad28ea4f33e82fae832c29/src/assets/brand/waterfall.svg). See [the attribution record](licenses/waterfall-upstream-evidence.txt) and [licence](licenses/apache-2.0-license.txt). [PaperMC’s logo terms](https://docs.papermc.io/misc/assets/) restrict selling products containing the Paper mark. Velocity permits limited compatibility display with restrictions on edits and advertising. Both keep ordinary titles so forks can modify and redistribute the app without carrying those conditions.

The wordmarks below follow the same identification assessment as TF2. For each, the linked Commons file record includes [PD-textlogo](https://commons.wikimedia.org/wiki/Template:PD-textlogo). The file was checked for a match to the game and imported without edits. The label is a copyright assessment of simple text or shapes, with no grant of trademark rights. It does not establish that the publisher approved AlphaGSM. Check local law and the intended presentation if reusing the marks elsewhere. [Bohemia’s guidelines](https://www.bohemia.net/en/community/game-content-usage-rules) specifically limit logo use to fair use and require an independent identity. Arma mods keep their own names. Game EULAs, marketing-kit terms and artwork grants are separate from this assessment. The [source manifest](../../src/assets/module-logos/manifest.json) records the hashes and credits.

| Entry | Source record | Credited creator |
| --- | --- | --- |
| `arma2coserver` | [Arma 2 Combined Operations](https://commons.wikimedia.org/wiki/File:ArmA_II_Logo.png) | Bohemia Interactive Studio (BIS) |
| `arma3.vanilla` | [Arma 3 vanilla](https://commons.wikimedia.org/wiki/File:ArmA_3_Logo_(Transparent).png) | Bohemia Interactive Studio (BIS) |
| `arma3server` | [Arma 3](https://commons.wikimedia.org/wiki/File:ArmA_3_Logo_(Transparent).png) | Bohemia Interactive Studio (BIS) |
| `armarserver` | [Arma Reforger](https://commons.wikimedia.org/wiki/File:Arma_Reforger_Logo_(Black_Transparent).svg) | Bohemia Interactive |
| `astroneerserver` | [ASTRONEER](https://commons.wikimedia.org/wiki/File:Astroneer_logo_black.svg) | System Era Softworks (individual designer unknown) |
| `blackops3server` | [Call of Duty: Black Ops III](https://commons.wikimedia.org/wiki/File:Call_of_Duty_Black_Ops_III.png) | Activision |
| `cod4server` | [Call of Duty 4](https://commons.wikimedia.org/wiki/File:Call_of_Duty_4_Modern_Warfare_Logo.jpg) | Activision, uploaded by Ja_nobasu |
| `codserver` | [Call of Duty](https://commons.wikimedia.org/wiki/File:CallofDutyLogo.svg) | Activision, uploaded by House |
| `counterstrikeglobaloffensive` | [Counter-Strike: Global Offensive (legacy)](https://commons.wikimedia.org/wiki/File:Counter-Strike_Global_Offensive_(w1024h128,_with_padding).svg) | GeMet and Sertion |
| `csserver` | [Counter-Strike](https://commons.wikimedia.org/wiki/File:Counter-Strike.svg) | GeMet |
| `enshrouded` | [Enshrouded](https://commons.wikimedia.org/wiki/File:Enshrouded-Logo.svg) | Keen Games |
| `gmodserver` | [Garry’s Mod](https://commons.wikimedia.org/wiki/File:Garry%27s_Mod_logo.svg) | Garry Newman |
| `hl2dmserver` | [Half-Life 2: Deathmatch](https://commons.wikimedia.org/wiki/File:Half-Life_2_text_logo.svg) | Valve |
| `hldmserver` | [Half-Life: Deathmatch](https://commons.wikimedia.org/wiki/File:Half-Life_1_logo.png) | Valve |
| `jk2server` | [Jedi Knight II: Jedi Outcast](https://commons.wikimedia.org/wiki/File:Jk2-logo.svg) | LucasArts |
| `mw3server` | [Call of Duty: Modern Warfare 3](https://commons.wikimedia.org/wiki/File:ModernWarfare3Logo.svg) | Activision and Infinity Ward, uploaded by House |
| `nsserver` | [Natural Selection](https://commons.wikimedia.org/wiki/File:Natural_Selection_logo_1.png) | Unknown Worlds Entertainment |
| `opforserver` | [Opposing Force](https://commons.wikimedia.org/wiki/File:Half-Life_Opposing_Force_Logo.png) | Gearbox Software, Valve Corporation |
| `pcars2server` | [Project CARS 2](https://commons.wikimedia.org/wiki/File:Project_Cars_2_video_game_logo_2017.png) | Slightly Mad Studios, Bandai Namco Entertainment |
| `pcarserver` | [Project CARS](https://commons.wikimedia.org/wiki/File:Project_CARS_logo.svg) | Slightly Mad Studios / Bandai Namco Entertainment |
| `pvrserver` | [Pavlov VR](https://commons.wikimedia.org/wiki/File:Pavlov_logo.png) | Dave Villarreal (davevillz) |
| `readyornotserver` | [Ready or Not](https://commons.wikimedia.org/wiki/File:Ready_or_Not_logo.png) | VOID Interactive |
| `rtcwserver` | [Return to Castle Wolfenstein](https://commons.wikimedia.org/wiki/File:RtCW-wordmark.svg) | Gray Matter Interactive, Nerve Software, id Software |
| `rust` | [Rust](https://commons.wikimedia.org/wiki/File:Rust_vector_logo.svg) | Facepunch Studios |
| `satisfactory` | [Satisfactory](https://commons.wikimedia.org/wiki/File:Satisfactory_game_logo_grey.png) | Coffee Stain Studios |
| `sonsoftheforestserver` | [Sons Of The Forest](https://commons.wikimedia.org/wiki/File:Sons_of_the_Forest_logo.jpg) | Endnight Games |
| `subnauticaserver` | [Subnautica community](https://commons.wikimedia.org/wiki/File:Subnautica_logo.png) | Unknown Worlds Entertainment |
| `theforestserver` | [The Forest](https://commons.wikimedia.org/wiki/File:The_Forest_game.png) | Endnight Games |
| `trackmaniaserver` | [Trackmania](https://commons.wikimedia.org/wiki/File:Trackmania_logo_2020.svg) | Ubisoft |
| `unturned` | [Unturned](https://commons.wikimedia.org/wiki/File:Unturned_logo.svg) | Smartly Dressed Games, SVG by RowanJ LP |

The [Wreckfest upload](https://commons.wikimedia.org/wiki/File:Wreckfest-logo.png) lists a CC licence without a corresponding grant from Bugbear on the file page. The [Terraria upload](https://commons.wikimedia.org/wiki/File:Terraria_Logo.png) claims uploader ownership without establishing authority to license the game mark. These files are excluded. The Wreckfest Mobile videos also describe a different release. Do not infer permission from a public download alone.
