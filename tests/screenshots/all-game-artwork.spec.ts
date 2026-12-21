import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
const catalog = JSON.parse(readFileSync(new URL("../../src/assets/game-art/catalog.json", import.meta.url), "utf8"));

const logoManifest = JSON.parse(readFileSync(new URL("../../src/assets/module-logos/manifest.json", import.meta.url), "utf8"));

test("every game has a distinct bundled image and offline licence text", async ({ page }) => {
  const external: string[] = [];
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (["http:", "https:"].includes(url.protocol) && !["localhost", "127.0.0.1"].includes(url.hostname)) {
      external.push(url.href);
      return route.abort();
    }
    return route.continue();
  });
  await page.goto("/games");
  await page.locator(".games-card > a").first().waitFor();
  while (await page.getByRole("button", { name: "Show more games", exact: true }).count()) {
    await page.getByRole("button", { name: "Show more games", exact: true }).click();
  }
  const images = page.locator(".games-art > img");
  await expect(images).toHaveCount(Object.keys(catalog.games).length);
  const sources = await images.evaluateAll(async (nodes) => {
    for (const node of nodes) (node as HTMLImageElement).loading = "eager";
    await Promise.all(nodes.map(node => (node as HTMLImageElement).decode()));
    return nodes.map(node => (node as HTMLImageElement).src);
  });
  expect(new Set(sources).size).toBe(Object.keys(catalog.games).length);
  const logos = page.locator(".games-art-logo img");
  await expect(logos).toHaveCount(Object.keys(logoManifest).length);
  await expect(page.locator(".games-card-title")).toHaveCount(Object.keys(catalog.games).length);
  await logos.evaluateAll(nodes => Promise.all(nodes.map(node => (node as HTMLImageElement).decode())));
  const collapsed = await logos.evaluateAll(nodes => nodes.filter(node => {
    const { width, height } = node.getBoundingClientRect();
    return width < 12 || height < 8;
  }).map(node => node.closest("a")?.getAttribute("aria-label")));
  expect(collapsed).toEqual([]);
  expect(external).toEqual([]);
  await page.getByText("Bundled artwork licences", { exact: true }).click();
  await expect(page.locator(".games-credits pre")).toContainText("Attribution-ShareAlike 3.0");
  await page.getByRole("searchbox").fill("teeworlds");
  await page.getByRole("link", { name: "Teeworlds", exact: true }).click();
  await page.getByText("Artwork credits", { exact: true }).click();
  await expect(page.getByRole("link", { name: "CC BY-SA-3.0", exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
