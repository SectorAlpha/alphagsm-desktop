import { expect, test } from "@playwright/test";

test("remote file manager move flow", async ({ page }) => {
  await page.goto("/servers/remote-cs2-west-01");

  await expect(page.getByRole("heading", { level: 2, name: "CS2 West Ops" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Move cs2.log" })).toBeVisible();

  await page.getByRole("button", { name: "Move cs2.log" }).click();
  await expect(page.getByLabel("Current path")).toHaveValue("cs2.log");

  await page.getByLabel("Move destination path").fill("cs2-renamed.log");
  await page.getByRole("button", { name: "Move Path" }).click();

  await expect(page.getByText("Moved file cs2.log to cs2-renamed.log.")).toBeVisible();
  await expect(page.getByRole("heading", { level: 3, name: "cs2-renamed.log" })).toBeVisible();
});

test("remote file manager move card screenshot", async ({ page }) => {
  await page.goto("/servers/remote-cs2-west-01");

  await expect(page.getByRole("button", { name: "Move cs2.log" })).toBeVisible();
  await page.getByRole("button", { name: "Move cs2.log" }).click();
  await page.getByLabel("Move destination path").fill("cs2-renamed.log");

  const filesCard = page.locator("article.detail-card").filter({
    has: page.getByText("Browse the proxied server file tree through the AlphaGSM API."),
  });

  await expect(filesCard).toHaveScreenshot("server-detail-file-manager-card.png");
});

test("remote file manager archive and extract flow", async ({ page }) => {
  await page.goto("/servers/remote-cs2-west-01");
  const archiveCard = page.locator("article.setting-card").filter({
    has: page.getByRole("button", { name: "Create Archive" }),
  });
  const extractCard = page.locator("article.setting-card").filter({
    has: page.getByRole("button", { name: "Extract Archive" }),
  });

  await expect(page.getByRole("button", { name: "Archive cfg" })).toBeVisible();
  await page.getByRole("button", { name: "Archive cfg" }).click();
  await expect(archiveCard.getByLabel("Source path")).toHaveValue("cfg");
  await expect(archiveCard.getByLabel("Archive path")).toHaveValue("cfg.zip");

  await page.getByRole("button", { name: "Create Archive" }).click();
  await expect(page.getByText("Archived directory cfg to cfg.zip.")).toBeVisible();
  await expect(page.getByRole("heading", { level: 3, name: "cfg.zip" })).toBeVisible();

  await page.getByRole("button", { name: "Extract cfg.zip" }).click();
  await extractCard.getByLabel("Destination path").fill("restored");
  await page.getByRole("button", { name: "Extract Archive" }).click();

  await expect(page.getByText("Extracted archive cfg.zip into restored.")).toBeVisible();
  await expect(page.getByText(/Path: .*\/restored/i)).toBeVisible();
});
