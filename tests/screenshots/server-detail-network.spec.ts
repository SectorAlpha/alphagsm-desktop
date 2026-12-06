import { expect, test } from "@playwright/test";

test("remote network card shows placement and ports", async ({ page }) => {
  await page.goto("/servers/remote-cs2-west-01");

  const networkCard = page.locator("article.detail-card").filter({
    has: page.getByText(
      "Review placement and allocation details without digging through generic runtime metadata.",
    ),
  });

  await expect(page.getByRole("heading", { level: 2, name: "CS2 West Ops" })).toBeVisible();
  await expect(networkCard.getByText("Node placement", { exact: true })).toBeVisible();
  await expect(networkCard.getByText("node-west-01", { exact: true })).toBeVisible();
  await expect(networkCard.getByText("Primary port", { exact: true })).toBeVisible();
  await expect(networkCard).toContainText("27015");
});

test("remote network card screenshot", async ({ page }) => {
  await page.goto("/servers/remote-cs2-west-01");

  const networkCard = page.locator("article.detail-card").filter({
    has: page.getByText(
      "Review placement and allocation details without digging through generic runtime metadata.",
    ),
  });

  await expect(networkCard).toHaveScreenshot("server-detail-network-card.png");
});
