import { test, expect, type Response } from "@playwright/test";

declare global {
  interface Window {
    m7Socket?: WebSocket;
    m7BlockStream?: boolean;
  }
}

test.skip(!process.env.COWHEALTH_COMPOSE_PROJECT, "Requires the disposable M7 stack");

function cowSnapshot(response: Response) {
  return new URL(response.url()).pathname === "/api/v1/cows/COW-001" &&
    response.request().method() === "GET";
}

test("a real WebSocket reconnect reloads telemetry missed during the outage", async ({ page }) => {
  test.setTimeout(60_000);
  const password = process.env.ADMIN_PASSWORD;
  const origin = process.env.APP_ORIGIN;
  if (!password || !origin) throw new Error("Run python3 scripts/check_m7.py ws");

  await page.addInitScript(() => {
    window.m7BlockStream = true;
    const NativeWebSocket = window.WebSocket;
    window.WebSocket = class extends NativeWebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        const target = new URL(url, location.href);
        if (window.m7BlockStream) target.pathname = "/m7-no-websocket-upgrade";
        super(target, protocols);
        window.m7Socket = this;
        // The server does not replay missed events. Drop frames so the test
        // requires the onopen REST refresh, even if an unrelated event arrives.
        this.addEventListener("message", (event) => event.stopImmediatePropagation());
      }
    };
  });
  await page.goto("/");
  await page.getByLabel("Логин", { exact: true }).fill("admin");
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Войти в систему" }).click();
  await expect(page.getByRole("heading", { name: "Обзор стада" })).toBeVisible();
  // Use an in-app link so the authenticated WebSocket survives navigation.
  await page.getByRole("link", { name: "Открыть монитор" }).click();
  await page.getByRole("link", { name: /COW-001/ }).click();
  const connected = page.getByText("Поток подключён", { exact: true });
  const activity = page.locator("article.metric-card").filter({
    has: page.getByText("Активность", { exact: true }),
  });
  await expect(activity).toContainText("Нет показаний");

  // Drain the initial onopen refresh before creating a gap in delivery.
  const initialRefresh = page.waitForResponse(cowSnapshot);
  await page.evaluate(() => { window.m7BlockStream = false; });
  await expect(connected).toBeVisible();
  expect((await initialRefresh).ok()).toBe(true);

  await page.evaluate(() => {
    window.m7BlockStream = true;
    window.m7Socket!.close();
  });
  await expect(page.getByText("Переподключение…", { exact: true })).toBeVisible();
  const identity = await page.request.get("/api/v1/auth/me");
  const { csrf_token } = await identity.json();
  const reading = {
    cow_id: "COW-001", metric_type: "activity_index", value: 0.73,
    recorded_at: new Date(Date.now() - 120_000).toISOString(),
  };
  const started = await page.request.post("/api/v1/simulations", {
    headers: { Origin: origin, "X-CSRF-Token": csrf_token },
    data: { farm_id: "demo", config: {
      cow_count: 1, metrics_enabled: [reading.metric_type],
      interval_ms_by_metric: { activity_index: 5000 },
      duration_seconds: 20, mode: "replay", scenario: "normal", seed: 42,
      playback_speed: 1, replay: [reading],
    } },
  });
  expect(started.status()).toBe(202);
  await expect.poll(async () => {
    const snapshot = await page.request.get("/api/v1/cows/COW-001");
    return (await snapshot.json()).latest?.activity_index?.value;
  }, { timeout: 15_000 }).toBe(0.73);
  await expect(activity).toContainText("Нет показаний");

  const refresh = page.waitForResponse(cowSnapshot);
  await page.evaluate(() => { window.m7BlockStream = false; });
  await expect(connected).toBeVisible({ timeout: 25_000 });
  const refreshed = await refresh;
  expect(refreshed.ok()).toBe(true);
  expect((await refreshed.json()).latest.activity_index.value).toBe(0.73);
  await expect(activity).toContainText("0,73");
});
