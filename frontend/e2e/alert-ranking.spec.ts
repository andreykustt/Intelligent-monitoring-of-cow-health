import { test, expect, type Page } from "@playwright/test";

test.skip(!process.env.COWHEALTH_COMPOSE_PROJECT, "Requires fixtures from check_alert_ranking");

async function login(page: Page, role: "admin" | "operator") {
  const password = process.env[role.toUpperCase() + "_PASSWORD"];
  if (!password) throw new Error("Run through scripts/run_stack_check.py check_alert_ranking");
  await page.goto("/");
  await page.getByLabel("Логин", { exact: true }).fill(role);
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Войти в систему" }).click();
  await expect(page.getByRole("heading", { name: "Обзор стада" })).toBeVisible();
}

function ranking(page: Page) {
  return page.getByRole("region", { name: "Коровы с наибольшим числом предупреждений" });
}

test("switches periods and opens a cow from the ranking chart", async ({ page }) => {
  await login(page, "operator");
  const chart = ranking(page);
  const period = chart.getByLabel("Период рейтинга");
  await expect(chart.getByRole("link", { name: /COW-001.*предупреждений: 2$/ })).toBeVisible();
  await expect(chart.getByRole("link").first()).toHaveAttribute("href", "/cows/COW-001");
  await period.selectOption("7d");
  await expect(chart.getByRole("link", { name: /COW-001.*предупреждений: 4$/ })).toBeVisible();
  await period.selectOption("30d");
  await expect(chart.getByRole("link", { name: /COW-001.*предупреждений: 6$/ })).toBeVisible();
  const canvas = chart.locator("canvas");
  await expect(canvas).toBeVisible();
  await canvas.click({ position: { x: 30, y: 18 } });
  await expect(page).toHaveURL(/\/cows\/COW-001$/);
  await expect(page.getByRole("heading", { name: /COW-001/ })).toBeVisible();
});

test("shows an empty result when switching to a farm without alerts", async ({ page }) => {
  await login(page, "admin");
  await page.getByLabel("Ферма", { exact: true }).selectOption("ranking-empty");
  await expect(ranking(page).getByText("За этот период предупреждений нет")).toBeVisible();
  await expect(ranking(page).getByRole("link")).toHaveCount(0);
});

test("shows progress and retries the selected period after a failed request", async ({ page }) => {
  await login(page, "operator");
  const chart = ranking(page);
  await expect(chart.getByRole("link").first()).toBeVisible();
  const target = /\/api\/v1\/analytics\/alert-ranking\?.*period=7d/;
  let release!: () => void;
  const response = new Promise<void>((resolve) => { release = resolve; });
  await page.route(target, async (route) => {
    await response;
    await route.fulfill({
      status: 503,
      json: { error: { message: "Рейтинг временно недоступен" } },
    });
  });
  await chart.getByLabel("Период рейтинга").selectOption("7d");
  try {
    await expect(chart.getByRole("status")).toHaveText("Загрузка рейтинга…");
  } finally {
    release();
  }
  await expect(chart.getByRole("alert")).toContainText("Рейтинг временно недоступен");
  await page.unroute(target);
  await chart.getByRole("button", { name: "Повторить загрузку" }).click();
  await expect(chart.getByRole("link", { name: /COW-001.*предупреждений: 4$/ })).toBeVisible();
});
