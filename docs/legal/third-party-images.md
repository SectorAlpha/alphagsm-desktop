# Third-Party Image Inventory

The current complete game catalog uses the defaults and licence records in [Game artwork](game-artwork.md). The inventory below also covers stock imagery retained elsewhere and historical logo files. The active logo subset and its per-file terms are listed in [the logo review](game-logo-review.md).

This repository vendors a small set of illustrative stock photos for internal product UI work.

Current policy:

- Only add images with explicit commercial-use permission.
- Do not add game screenshots, fan art, or marketing renders unless the copyright holder publishes clear reuse terms that cover product UI use.
- Keep a source record for every checked-in image, even when attribution is optional.
- When third-party art is visible in the product UI, include a small nearby source link even when attribution is not legally required.
- Re-check license terms before shipping any public build.

Current starter set:

| File | Current UI use | Source | Creator | License basis | Notes |
| --- | --- | --- | --- | --- | --- |
| `src/assets/module-art/tf2-industrial-trainyard.jpg` | Team Fortress 2 module card | https://unsplash.com/photos/a-train-yard-with-many-trains-on-the-tracks-jIh6qBs16qo | Howei Wang | Unsplash License, commercial use allowed without required attribution: https://unsplash.com/license | Downloaded 2026-05-02 via `https://unsplash.com/photos/jIh6qBs16qo/download?force=true&w=1280` |
| `src/assets/module-art/cs2-urban-night.jpg` | Counter-Strike 2 module card | https://unsplash.com/photos/people-standing-near-lamp-post-and-building-VH7NuUbj104 | Filip Mroz | Unsplash License, commercial use allowed without required attribution: https://unsplash.com/license | Downloaded 2026-05-02 via `https://unsplash.com/photos/VH7NuUbj104/download?force=true&w=1280` |
| `src/assets/module-art/minecraft-forest-aerial.jpg` | Minecraft module cards | https://unsplash.com/photos/aerial-shot-of-forest-2Hzmz15wGik | pine watt | Unsplash License, commercial use allowed without required attribution: https://unsplash.com/license | Downloaded 2026-05-02 via `https://unsplash.com/photos/2Hzmz15wGik/download?force=true&w=1280` |
| `src/assets/module-art/ark-jungle-canopy.jpg` | Ark module card | https://unsplash.com/photos/green-and-brown-forest--A2IuOZnmHs | Hidayat Abisena | Unsplash License, commercial use allowed without required attribution: https://unsplash.com/license | Downloaded 2026-05-02 via `https://unsplash.com/photos/-A2IuOZnmHs/download?force=true&w=1280` |

Verified logo assets used in UI:

| File | Current UI use | Source | Copyright basis | Trademark caveat | Notes |
| --- | --- | --- | --- | --- | --- |
| `src/assets/module-logos/tf2-logo.png` | Team Fortress 2 hero/card logo | https://commons.wikimedia.org/wiki/File:Team-Fortress-2-logo.png | Wikimedia Commons tags the file as `PD-textlogo` | Yes; file page explicitly says trademark restrictions may still apply | Downloaded 2026-05-02 from `https://upload.wikimedia.org/wikipedia/commons/7/71/Team-Fortress-2-logo.png` |
| `src/assets/module-logos/cs2-logo.svg` | Counter-Strike hero/card logo | https://commons.wikimedia.org/wiki/File:Counter-Strike_vertical_logo_(2023).svg | Wikimedia Commons tags the file as `PD-textlogo` | Yes; file page explicitly says trademark restrictions may still apply | Downloaded 2026-05-02 from `https://upload.wikimedia.org/wikipedia/commons/2/26/Counter-Strike_vertical_logo_%282023%29.svg` |
| `src/assets/module-logos/minecraft-logo.svg` | Minecraft hero/card logo | https://commons.wikimedia.org/wiki/File:Minecraft_Logo-en.svg | Wikimedia Commons tags the file as `PD-textlogo` | Yes; file page explicitly says trademark restrictions may still apply | Downloaded 2026-05-02 from `https://upload.wikimedia.org/wikipedia/commons/c/cb/Minecraft_Logo-en.svg` |

Operational note:

- These images are illustrative atmosphere only. Game names, logos, and trademarks referenced by AlphaGSM modules remain the property of their respective owners.
- The current UI also renders generated text-based module marks such as `TF2` and `CS2`. These are product-side identifiers, separate from any official logo files.
- First-party repository artwork now covers the generic operations fallback and the Fabric-specific module variant, so those entries are intentionally omitted from the third-party asset inventory.
- No verified Wikimedia Commons ARK logo file was found in this pass, so the ARK module still uses the generated mark fallback instead of a downloaded official logo asset.
- The Fabric logo is covered by the explicit CC0 grant in FabricMC/community/media/unascribed. The current registry uses that file to identify Fabric support. See the logo review for the pinned source.
- This file is operational record-keeping, not legal advice.