import { expect, test } from "@playwright/test";

type ScreenshotCase = {
  name: string;
  path: string;
  theme?: "light";
};

const screenshotCases = [
  {
    name: "overview-local",
    path: "/overview?scenario=local",
  },
  {
    name: "servers-local",
    path: "/servers?scenario=local",
  },
  {
    name: "server-detail-local",
    path: "/servers/tf2-main?scenario=local",
  },
  {
    name: "server-create-local",
    path: "/servers/create?scenario=local",
  },
  {
    name: "config-local",
    path: "/config?scenario=local",
  },
  {
    name: "jobs-local",
    path: "/jobs?scenario=local",
  },
  {
    name: "backups-local-light",
    path: "/backups?scenario=local",
    theme: "light",
  },
  {
    name: "jobs-local-light",
    path: "/jobs?scenario=local",
    theme: "light",
  },
  {
    name: "mods-local-light",
    path: "/mods?scenario=local",
    theme: "light",
  },
  {
    name: "nodes-authed-remote-light",
    path: "/nodes?scenario=authed-remote",
    theme: "light",
  },
  {
    name: "overview-local-missing-install",
    path: "/overview?scenario=local-missing-install",
  },
  {
    name: "servers-local-placeholder",
    path: "/servers?scenario=local-placeholder",
  },
  {
    name: "server-detail-local-placeholder",
    path: "/servers/ops-sandbox?scenario=local-placeholder",
  },
  {
    name: "server-create-local-missing-install",
    path: "/servers/create?scenario=local-missing-install",
  },
  {
    name: "overview-authed-remote",
    path: "/overview?scenario=authed-remote",
  },
  {
    name: "servers-authed-remote",
    path: "/servers?scenario=authed-remote",
  },
  {
    name: "server-detail-authed-remote",
    path: "/servers/remote-cs2-west-01?scenario=authed-remote",
  },
  {
    name: "server-create-authed-remote",
    path: "/servers/create?scenario=authed-remote",
  },
  {
    name: "config-authed-remote",
    path: "/config?scenario=authed-remote",
  },
  {
    name: "jobs-authed-remote",
    path: "/jobs?scenario=authed-remote",
  },
  {
    name: "overview-local-light",
    path: "/overview?scenario=local",
    theme: "light",
  },
  {
    name: "servers-local-light",
    path: "/servers?scenario=local",
    theme: "light",
  },
  {
    name: "server-detail-local-light",
    path: "/servers/tf2-main?scenario=local",
    theme: "light",
  },
  {
    name: "config-local-light",
    path: "/config?scenario=local",
    theme: "light",
  },
  {
    name: "servers-local-placeholder-light",
    path: "/servers?scenario=local-placeholder",
    theme: "light",
  },
] satisfies readonly ScreenshotCase[];

for (const screenshotCase of screenshotCases) {
  test(`${screenshotCase.name} screenshot`, async ({ page }) => {
    if (screenshotCase.theme === "light") {
      await page.addInitScript(() => {
        window.localStorage.setItem("alphagsm.theme", "light");
      });
    }

    await page.goto(screenshotCase.path);
    await expect(page).toHaveScreenshot(`${screenshotCase.name}.png`, {
      fullPage: true,
    });
  });
}