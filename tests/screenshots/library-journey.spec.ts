import { expect, test } from "@playwright/test";

for (const width of [1440, 390]) {
 for (const theme of ["dark", "light"] as const) {
  test(`browse and find a game from the library at ${width}px in ${theme}`, async ({ page }, testInfo) => {
    if (theme === "light") await page.addInitScript(() => localStorage.setItem("alphagsm.theme", "light"));
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Server Library" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Explore games" })).toBeVisible();
    await page.getByRole("link", { name: "Sandbox Minecraft" }).waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: testInfo.outputPath("library.png") });

    const gameCategory = page.getByRole("link", { name: "Sandbox Minecraft" });
    await gameCategory.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("searchbox", { name: "Search games" })).toHaveValue("Minecraft");
    await page.getByRole("link", { name: "Minecraft / Vanilla" }).click();
    await expect(page.getByRole("heading", { name: "Minecraft / Vanilla" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Download & set up" })).toHaveCount(0);

    await page.getByRole("link", { name: "Library", exact: true }).click();
    await page.getByRole("link", { name: "Download a game server" }).click();
    await expect(page.getByRole("heading", { name: "Browse games" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => Boolean((window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__))).toBe(false);
    await page.screenshot({ path: testInfo.outputPath("games.png") });
  });
 }
}

test("offer computer setup from an empty desktop library", async ({ page }) => {
  await page.goto("/?scenario=local-missing-install");
  await page.getByRole("link", { name: "Set up this computer" }).click();
  await expect(page).toHaveURL(/\/setup\?scenario=local-missing-install/);
  await expect(page.getByRole("heading", { name: /set up this computer/i }).first()).toBeVisible();
});

for (const theme of ["dark", "light"] as const) {
 test(`recovery controls fit minimum desktop window in ${theme}`, async ({page}, testInfo) => {
  await page.addInitScript((value) => localStorage.setItem("alphagsm.theme", value), theme);
  await page.setViewportSize({width:1100,height:720});
  await page.goto("/backups?scenario=local");
  for (const name of ["Run Backup", "Run Restore"]) {
   const box = await page.getByRole("button", {name}).boundingBox();
   expect(box).not.toBeNull();
   expect(box!.y).toBeGreaterThanOrEqual(0);
   expect(box!.y + box!.height).toBeLessThanOrEqual(720);
  }
  await page.screenshot({path:testInfo.outputPath("backups-minimum.png")});
 });
 test(`server detail fits narrow shared frontend in ${theme}`, async ({page}, testInfo) => {
  await page.addInitScript((value) => localStorage.setItem("alphagsm.theme", value), theme);
  await page.setViewportSize({width:390,height:844});
  await page.goto("/servers/tf2-main?scenario=local");
  await expect(page.getByRole("heading", {name:/TF2|Team Fortress/i}).first()).toBeVisible();
  const dimensions = await page.evaluate(() => ({width:document.documentElement.scrollWidth,viewport:document.documentElement.clientWidth}));
  expect(dimensions.width).toBeLessThanOrEqual(dimensions.viewport);
  await page.screenshot({path:testInfo.outputPath("detail-narrow.png")});
 });
}
