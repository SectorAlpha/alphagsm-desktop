import { expect, test } from "@playwright/test";

test("remote automation and activity flow", async ({ page }) => {
  await page.goto("/servers/remote-cs2-west-01");

  await expect(page.getByRole("heading", { level: 2, name: "CS2 West Ops" })).toBeVisible();
  await expect(page.getByText("Recent Activity", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Restarted the CS2 west operations shard after a content sync."),
  ).toBeVisible();

  const automationCard = page.locator("article.detail-card").filter({
    has: page.getByText("Author and manage recurring server operations without leaving the detail view."),
  });

  await automationCard.getByLabel("Schedule name").fill("Match Shutdown Notice");
  await automationCard.getByLabel("Action").selectOption("command");
  await automationCard.getByLabel("Cadence").fill("Every Friday at 22:00 UTC");
  await automationCard
    .getByLabel("Command preview")
    .fill("say Match server rotating in 10 minutes");
  await automationCard.getByRole("button", { name: "Create Schedule" }).click();

  await expect(page.getByText("Created schedule Match Shutdown Notice.")).toBeVisible();
  const createdScheduleCard = automationCard.locator("article.setting-card").filter({
    has: page.getByRole("heading", { level: 3, name: "Match Shutdown Notice" }),
  });
  await expect(createdScheduleCard).toBeVisible();
  await expect(page.getByText("Created the Match Shutdown Notice schedule.")).toBeVisible();

  const weeklyRestartCard = automationCard.locator("article.setting-card").filter({
    has: page.getByRole("heading", { level: 3, name: "Weekly Restart" }),
  });
  await weeklyRestartCard.getByRole("button", { name: "Disable" }).click();
  await expect(page.getByText("Disabled schedule Weekly Restart.")).toBeVisible();
  await expect(page.getByText("Disabled the Weekly Restart schedule.")).toBeVisible();

  await createdScheduleCard.getByRole("button", { name: "Delete Schedule" }).click();
  await expect(page.getByText("Deleted schedule Match Shutdown Notice.")).toBeVisible();
  await expect(page.getByText("Deleted the Match Shutdown Notice schedule.")).toBeVisible();
  await expect(createdScheduleCard).toHaveCount(0);
});

test("remote automation card screenshot", async ({ page }) => {
  await page.goto("/servers/remote-cs2-west-01");

  const automationCard = page.locator("article.detail-card").filter({
    has: page.getByText("Author and manage recurring server operations without leaving the detail view."),
  });

  await expect(automationCard).toBeVisible();
  await expect(automationCard).toHaveScreenshot("server-detail-automation-card.png");
});
