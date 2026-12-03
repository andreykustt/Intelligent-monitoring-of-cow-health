import { test, expect, type Page, type BrowserContext } from "@playwright/test";
import { readFileSync } from "node:fs";
const env = Object.fromEntries(
  readFileSync("../.env", "utf8")
    .split("\n")
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i), l.slice(i + 1)];
    }),
);
let adminState: Awaited<ReturnType<BrowserContext["storageState"]>>;
test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext();
  const response = await context.request.post(
    (process.env.APP_ORIGIN || "http://localhost:8080") + "/api/v1/auth/login",
    {
      headers: { Origin: process.env.APP_ORIGIN || "http://localhost:8080" },
      data: { username: "admin", password: env.ADMIN_PASSWORD },
    },
  );
  expect(
    response.status(),
    "Create one reusable admin session for UX checks",
  ).toBe(200);
  adminState = await context.storageState();
  await context.close();
});
async function login(page: Page) {
  await page.context().addCookies(adminState.cookies);
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Обзор стада", exact: true }),
  ).toBeVisible();
}
test("login fits small screens and password visibility is accessible", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Добро пожаловать" }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  expect(
    await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .some((entry) => /\/assets\/charts?-/.test(entry.name)),
    ),
  ).toBe(false);
  await page.getByRole("button", { name: "Показать пароль" }).click();
  await expect(page.getByLabel("Пароль", { exact: true })).toHaveAttribute(
    "type",
    "text",
  );
  await page.getByRole("button", { name: "Скрыть пароль" }).click();
  await expect(page.getByLabel("Пароль", { exact: true })).toHaveAttribute(
    "type",
    "password",
  );
});
test("mobile navigation hides focus, traps it when open and closes with Escape", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page);
  await expect(page.locator(".sidebar")).toBeHidden();
  await page.keyboard.press("Tab");
  expect(
    await page.evaluate(() => !!document.activeElement?.closest(".sidebar")),
  ).toBe(false);
  await page.keyboard.press("Tab"); // Leave the visible skip-link before pointer interaction.
  const open = page.locator(".topbar .mobile-menu");
  await open.click();
  await expect(open).toHaveAttribute("aria-expanded", "true");
  await expect(
    page.getByRole("link", { name: "Монитор", exact: true }),
  ).toBeVisible();
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    expect(
      await page.evaluate(() => !!document.activeElement?.closest(".sidebar")),
    ).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(page.locator(".sidebar")).toBeHidden();
  await expect(open).toBeFocused();
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(
    await page
      .locator(".sidebar")
      .evaluate((el) => getComputedStyle(el).transitionDuration),
  ).toBe("0s");
});
test("nine screens fit four viewport widths", async ({ page }) => {
  test.setTimeout(90000);
  await login(page);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  for (const width of [375, 768, 1280, 1920]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
    for (const route of [
      "/",
      "/monitor",
      "/cows/COW-001",
      "/records",
      "/alerts",
      "/simulations",
      "/animals",
      "/users",
    ]) {
      await page.goto(route);
      await expect(page.locator("main.content h1")).toBeVisible();
      await expect(page.locator("main.content .loading")).toHaveCount(0);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        `${route} at ${width}`,
      ).toBe(width);
    }
  }
  expect(errors).toEqual([]);
});
test("wide header shares content alignment", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 900 });
  await login(page);
  const delta = await page.evaluate(
    () =>
      document.querySelector(".topbar select")!.getBoundingClientRect().x -
      document.querySelector(".page-heading")!.getBoundingClientRect().x,
  );
  expect(Math.abs(delta)).toBeLessThan(1);
});
test("temporary session failure offers retry instead of login", async ({
  page,
}) => {
  await page.route("**/api/v1/auth/me", (r) =>
    r.fulfill({
      status: 503,
      json: { error: { message: "Сервис недоступен" } },
    }),
  );
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Не удалось проверить сессию" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Повторить загрузку" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Добро пожаловать" }),
  ).toHaveCount(0);
});
test("failed list and chart do not claim empty results", async ({ page }) => {
  await login(page);
  await page.route("**/api/v1/cows?*", (r) =>
    r.fulfill({
      status: 503,
      json: { error: { message: "Список недоступен" } },
    }),
  );
  await page.goto("/monitor");
  await expect(page.getByRole("alert")).toContainText("Список недоступен");
  await expect(
    page.getByText("Животные не найдены", { exact: true }),
  ).toHaveCount(0);
  await page.route("**/api/v1/telemetry/history?*", (r) =>
    r.fulfill({
      status: 503,
      json: { error: { message: "История недоступна" } },
    }),
  );
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("История недоступна");
  await expect(
    page.getByText("Нет показаний за выбранный период", { exact: true }),
  ).toHaveCount(0);
});
test("monitor preserves URL context and debounces search", async ({ page }) => {
  await login(page);
  await page.goto("/monitor?q=COW-001&sort=-id&page=1");
  await page.getByRole("link", { name: /COW-001/ }).click();
  await page.getByRole("link", { name: "Вернуться к монитору" }).click();
  await expect(page).toHaveURL(/\/monitor\?q=COW-001&sort=-id&page=1$/);
  await expect(page.getByLabel("Поиск животных")).toHaveValue("COW-001");
  await page.goto("/monitor");
  await expect(page.locator("tbody tr").first()).toBeVisible();
  let requests = 0;
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/cows?")) requests++;
  });
  await page
    .getByLabel("Поиск животных")
    .pressSequentially("COW-001", { delay: 30 });
  await expect(page.locator("tbody tr")).toHaveCount(1);
  expect(requests).toBeLessThanOrEqual(2);
});
test("manual forms group quarters, show lab units and align controls", async ({
  page,
}) => {
  await login(page);
  await page.goto("/records?cow_id=COW-001");
  await expect(
    page.getByRole("group", { name: "Проводимость по четвертям вымени" }),
  ).toBeVisible();
  await page.getByLabel("Тип записи").selectOption("laboratory-results");
  await page.getByLabel("Анализ", { exact: true }).selectOption("scc");
  await expect(page.getByLabel(/Результат/)).toHaveAttribute("type", "number");
  await expect(
    page.locator("label").filter({ has: page.locator('[name="value"]') }),
  ).toContainText("клеток/мл");
  await page.getByLabel("Тип записи").selectOption("veterinary-examinations");
  const difference = await page.evaluate(() =>
    Math.abs(
      document
        .querySelector('[name="rectal_temperature_c"]')!
        .getBoundingClientRect().y -
        document
          .querySelector('[name="reproductive_status"]')!
          .getBoundingClientRect().y,
    ),
  );
  expect(difference).toBeLessThan(1);
  await expect(page.getByLabel("Заметки")).toHaveJSProperty(
    "tagName",
    "TEXTAREA",
  );
  await page.getByRole("button", { name: "Сохранить запись" }).click();
  await expect(page.locator(".error-summary")).toBeFocused();
  await expect(page.getByLabel("Заметки")).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await page.locator(".error-summary a").click();
  await expect(page.getByLabel("Заметки")).toBeFocused();
  await page.getByLabel("Заметки").fill("Тест без сохранения");
  await expect(page.getByLabel("Заметки")).not.toHaveAttribute(
    "aria-invalid",
    "true",
  );
});
test("history chart shows gaps and preserves one canvas on update", async ({
  page,
}) => {
  await login(page);
  const now = Date.now();
  const points = [0, 1, 2].map((i) => ({
    recorded_at: new Date(now - (3 - i) * 60000).toISOString(),
    value: i === 1 ? null : 38.5 + i / 10,
    min: 38,
    max: 39,
    count: i === 1 ? 0 : 4,
  }));
  await page.route("**/api/v1/telemetry/history?*", (r) =>
    r.fulfill({ json: points }),
  );
  await page.goto("/");
  await expect(page.locator(".chart canvas")).toHaveCount(1);
  await page
    .locator(".chart canvas")
    .evaluate((el) => el.setAttribute("data-instance", "retained"));
  await page.getByLabel("Период", { exact: true }).selectOption("24");
  await expect(
    page.locator('.chart canvas[data-instance="retained"]'),
  ).toHaveCount(1);
  await expect(page.getByText(/Пропуски внутри периода видны как разрывы/)).toBeVisible();
  await expect(page.getByText("Таблица значений графика", { exact: true })).toHaveCount(0);
});

test("failed manual save retains input and offers accurate feedback", async ({
  page,
}) => {
  await login(page);
  await page.goto("/records?cow_id=COW-001");
  await page.getByLabel("Тип записи").selectOption("inspections");
  await page
    .getByLabel("Комментарий", { exact: true })
    .fill("Наблюдение должно сохраниться в форме");
  await page.route("**/api/v1/inspections", (r) =>
    r.fulfill({
      status: 503,
      json: { error: { message: "Сохранение временно недоступно" } },
    }),
  );
  await page
    .getByRole("button", { name: "Сохранить запись", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "Сохранение временно недоступно",
  );
  await expect(page.getByLabel("Комментарий", { exact: true })).toHaveValue(
    "Наблюдение должно сохраниться в форме",
  );
  await expect(
    page.getByRole("button", { name: "Сохранить запись", exact: true }),
  ).toBeEnabled();
});
test("alert comments belong to the selected event", async ({ page }) => {
  await login(page);
  const alerts = ["one", "two"].map((id) => ({
    id,
    cow_id: "COW-001",
    state: "open",
    last_seen: new Date().toISOString(),
  }));
  await page.route("**/api/v1/alerts?*", (r) =>
    r.fulfill({ json: { items: alerts, total: 2, page: 1, page_size: 25 } }),
  );
  await page.route(/\/api\/v1\/alerts\/(one|two)$/, (r) =>
    r.fulfill({
      json: {
        ...alerts[0],
        prediction: {
          model_version: "synthetic-lof-v1",
          status: "anomaly",
          anomaly_score: 0.5,
          window_start: "2026-12-02T14:10:00Z",
          window_end: "2026-12-02T15:10:00Z",
          metric_summary: [{
            metric_type: "body_temperature_c",
            mean: 39.8,
            stddev: 0.2,
            slope_per_minute: 0.01,
          }],
        },
        actions: [],
      },
    }),
  );
  await page.goto("/alerts");
  await page
    .getByRole("button", { name: "Подробности и действия" })
    .nth(0)
    .click();
  await expect(page.getByRole("heading", { name: "Почему сработало уведомление" })).toBeVisible();
  await expect(page.getByText(/Оценка аномальности за этот период/)).toContainText(
    "0,5. Модель отметила аномалию, потому что оценка превысила порог срабатывания (0).",
  );
  const temperature = page.getByRole("row", { name: /Температура тела/ });
  await expect(temperature.getByRole("cell")).toHaveText([
    "39,8 °C", "0,2 °C", "Рост примерно на 0,6 °C за час",
  ]);
  await page
    .getByLabel("Комментарий", { exact: true })
    .fill("Комментарий первого события");
  await page
    .getByRole("button", { name: "Подробности и действия" })
    .nth(1)
    .click();
  await expect(page.getByLabel("Комментарий", { exact: true })).toHaveValue("");
  await expect(
    page.getByRole("button", { name: "Закрыть с комментарием" }),
  ).toBeDisabled();
});
test("password reset has local pending and success feedback", async ({
  page,
}) => {
  await login(page);
  await page.goto("/users");
  const row = page
    .locator(".user-row")
    .filter({ has: page.getByText("operator", { exact: true }) });
  await row.getByRole("button", { name: "Сбросить пароль" }).click();
  await row.getByLabel("Новый пароль").fill("Browser-Test-Password-2026");
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/v1/users/*/password", async (r) => {
    await gate;
    await r.fulfill({ json: { ok: true } });
  });
  await row
    .getByRole("button", { name: "Установить и отозвать сессии" })
    .click();
  await expect(row.getByRole("button", { name: "Сохранение…" })).toBeDisabled();
  release();
  await expect(row.getByRole("status")).toHaveText(
    "Пароль изменён, сессии завершены",
  );
});
test("simulation controls await actual state and live telemetry renders", async ({
  page,
}) => {
  test.setTimeout(60000);
  await login(page);
  await page.goto("/simulations");
  await page
    .getByRole("button", { name: "Новая симуляция", exact: true })
    .click();
  await page.getByLabel("Животных", { exact: true }).fill("2");
  await page.getByLabel("Длительность, секунд", { exact: true }).fill("120");
  const accepted = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/v1/simulations") &&
      r.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "Запустить симуляцию", exact: true })
    .click();
  const response = await accepted;
  expect(response.status()).toBe(202);
  const { id } = await response.json();
  let stopped = false;
  try {
    const run = page
      .locator("article.record")
      .filter({ has: page.locator("code").filter({ hasText: id }) });
    await expect(run.locator(".badge")).toHaveText("Работает", {
      timeout: 15000,
    });
    await run.getByRole("button", { name: "Пауза", exact: true }).click();
    await expect(run.locator(".badge")).toHaveText("Приостановлено", {
      timeout: 15000,
    });
    await run.getByRole("button", { name: "Продолжить", exact: true }).click();
    await expect(run.locator(".badge")).toHaveText("Работает", {
      timeout: 15000,
    });
    await page.goto("/cows/COW-001");
    await expect(page.locator(".chart canvas")).toHaveCount(1, {
      timeout: 15000,
    });
    await page.goto("/simulations");
    const active = page
      .locator("article.record")
      .filter({ has: page.locator("code").filter({ hasText: id }) });
    await active
      .getByRole("button", { name: "Остановить", exact: true })
      .click();
    await expect(active.locator(".badge")).toHaveText("Остановлено", {
      timeout: 15000,
    });
    stopped = true;
  } finally {
    if (!stopped) {
      const identity = await (await page.request.get("/api/v1/auth/me")).json();
      await page.request.post(`/api/v1/simulations/${id}/stop`, {
        headers: { "X-CSRF-Token": identity.csrf_token },
        data: {},
      });
    }
  }
});

test("short landscape viewport and long animal labels remain usable", async ({
  page,
}) => {
  await login(page);
  await page.setViewportSize({ width: 640, height: 450 });
  await page.goto("/records");
  await expect(
    page.getByRole("button", { name: "Сохранить запись", exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    640,
  );
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route("**/api/v1/cows?*", (r) =>
    r.fulfill({
      json: {
        items: [
          {
            id: "COW-" + "A".repeat(60),
            name: "Очень длинное учебное имя животного ".repeat(3),
            farm_id: "demo",
            latest: {},
            status: "insufficient_data",
          },
        ],
        total: 1,
        page: 1,
        page_size: 25,
      },
    }),
  );
  await page.goto("/animals");
  await expect(
    page.getByRole("button", { name: "Изменить", exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
});

test("return from a deep monitor row restores scroll and opens detail at top", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page);
  await page.goto("/monitor?q=COW-&page=1");
  const row = page.getByRole("link", { name: /COW-020/ });
  await row.scrollIntoViewIfNeeded();
  const scroll = await page.evaluate(() => window.scrollY);
  expect(scroll).toBeGreaterThan(500);
  await row.click();
  await expect(page.getByRole("heading", { name: /COW-020/ })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await page.getByRole("link", { name: "Вернуться к монитору" }).click();
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(500);
});
