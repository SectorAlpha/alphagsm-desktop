import { test, expect } from "@playwright/test";

test("personal game pictures persist while server overrides and logos stay independent", async ({ page }) => {
  await page.goto("/games?q=Team+Fortress+2");
  await page.getByRole("link", { name: "Team Fortress 2", exact: true }).click();
  const heading = page.locator(".install-heading");
  const cover = heading.locator(".games-art > img");
  const original = await cover.getAttribute("src");
  await page.getByLabel("Choose game picture for Team Fortress 2", { exact: true })
    .setInputFiles("src/assets/game-art/teamfortress2.svg");
  await expect(page.getByRole("status")).toContainText("PNG, JPEG or WebP");
  await expect(cover).toHaveAttribute("src", original!);
  await expect(heading.locator(".games-art-logo img")).toBeVisible();
  await page.getByLabel("Choose game picture for Team Fortress 2", { exact: true })
    .setInputFiles("src/assets/game-art/twserver.png");
  await expect(cover).toHaveAttribute("src", /^data:image\/jpeg;base64,/);
  const custom = await cover.getAttribute("src");
  await expect(heading.locator(".games-art-logo img")).toBeVisible();
  await page.reload();
  await expect(cover).toHaveAttribute("src", custom!);
  await page.goto("/servers?scenario=ssh-fleet");
  const cards = page.locator(".library-card").filter({ hasText: "tf2-main" });
  await expect(cards).toHaveCount(3);
  for (const card of await cards.all()) {
    await expect(card.locator(".library-card-cover > img:not(.library-card-logo)")).toHaveAttribute("src", custom!);
    await expect(card.locator(".library-card-logo")).toBeVisible();
  }
  const first = cards.first();
  await first.getByText("Customize banner", { exact: true }).click();
  await first.getByLabel("Custom banner", { exact: true }).setInputFiles("src/assets/game-art/xntserver.jpg");
  const firstPic = first.locator(".library-card-cover > img:not(.library-card-logo)");
  await expect(firstPic).not.toHaveAttribute("src", custom!);
  const override = await firstPic.getAttribute("src");
  await page.goto("/games?q=Team+Fortress+2");
  await page.getByRole("link", { name: "Team Fortress 2", exact: true }).click();
  await page.getByLabel("Choose game picture for Team Fortress 2", { exact: true })
    .setInputFiles("src/assets/game-art/ss14server.webp");
  await expect(cover).not.toHaveAttribute("src", custom!);
  const newer = await cover.getAttribute("src");
  await page.goto("/servers?scenario=ssh-fleet");
  await expect(firstPic).toHaveAttribute("src", override!);
  await expect(cards.nth(1).locator(".library-card-cover > img:not(.library-card-logo)")).toHaveAttribute("src", newer!);
  await first.getByText("Customize banner", { exact: true }).click();
  await first.getByRole("button", { name: "Use Preset Art", exact: true }).click();
  await expect(firstPic).toHaveAttribute("src", newer!);
  await expect(first.locator(".library-card-logo")).toBeVisible();
  await page.reload();
  await expect(firstPic).toHaveAttribute("src", newer!);
  await page.goto("/games?q=Team+Fortress+2");
  await page.getByRole("link", { name: "Team Fortress 2", exact: true }).click();
  await page.getByRole("button", { name: "Reset game picture", exact: true }).click();
  await expect(cover).toHaveAttribute("src", original!);
});

test("server detail picture controls receive pointer input above the hero shading", async ({ page }) => {
  await page.goto("/servers/tf2-main?scenario=local");
  const picker = page.getByLabel("Choose game picture for Team Fortress 2", { exact: true });
  const hero = page.getByRole("region", { name: "tf2-main visual header", exact: true });
  await hero.scrollIntoViewIfNeeded();
  await hero.locator(".game-picture-upload").click({ trial: true });
  await picker.setInputFiles("src/assets/game-art/twserver.png");
  await expect(hero.locator(".module-hero-image")).toHaveAttribute("src", /^data:image\/jpeg;base64,/);
  await hero.getByRole("button", { name: "Reset game picture", exact: true }).click();
  await expect(hero.locator(".module-hero-image")).not.toHaveAttribute("src", /^data:image\/jpeg;base64,/);
  await expect(hero.locator(".module-official-logo")).toBeVisible();
});

test("a game with no bundled logo supports a transparent local logo and independent reset", async ({ page }) => {
  await page.goto("/games?q=Wreckfest");
  await page.getByRole("link", { name: "Wreckfest", exact: true }).click();
  const heading = page.locator(".install-heading");
  const cover = heading.locator(".games-art > img");
  const original = await cover.getAttribute("src");
  const logo = heading.locator(".games-art-logo img");
  await expect(heading.locator(".game-title-mark")).toHaveText("Wreckfest");
  await page.getByLabel("Choose game logo for Wreckfest").setInputFiles("src/assets/module-logos/fabric-logo.png");
  await expect(logo).toHaveAttribute("src", /^data:image\/png;base64,/);
  await page.reload();
  await expect(logo).toBeVisible();
  await heading.getByText("Artwork credits", { exact: true }).click();
  await expect(heading).toContainText("Your logo");
  await expect(heading).not.toContainText("Logo via");
  await expect(cover).toHaveAttribute("src", original!);
  await page.getByRole("button", { name: "Reset game logo" }).click();
  await expect(logo).toHaveCount(0);
  await expect(heading.locator(".game-title-mark")).toHaveText("Wreckfest");
});
