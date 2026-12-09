import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  NavLink,
  Routes,
  Route,
  Navigate,
  useLocation,
} from "react-router-dom";
import { api, ApiError, setCSRF, farmName, type Identity } from "./api";
import { type LiveReading } from "./simulation-log";
import { ErrorBox, Icon, ValidatedForm } from "./components";
import { Monitor, CowDetail, OverviewPage } from "./monitor";
import { ManualPage } from "./manual";
import {
  AlertsPage,
  SimulationsPage,
  UsersPage,
  AnimalsPage,
} from "./management";
export function App() {
  const client = useQueryClient();
  const [expired, setExpired] = useState(false);
  const me = useQuery({
    queryKey: ["me"],
    queryFn: () => api<Identity>("/auth/me"),
    retry: false,
    enabled: !expired,
  });
  useEffect(() => {
    const fn = () => {
      setExpired(true);
      client.clear();
    };
    window.addEventListener("session-expired", fn);
    return () => window.removeEventListener("session-expired", fn);
  }, [client]);
  if (me.isPending && !expired)
    return <div className="boot">Загрузка приложения…</div>;
  if (
    !expired &&
    !me.data &&
    me.error &&
    !(me.error instanceof ApiError && me.error.status === 401)
  )
    return (
      <main className="boot">
        <section className="panel">
          <h1>Не удалось проверить сессию</h1>
          <p>
            Сервис временно недоступен. Повторите попытку; повторный вход пока
            не требуется.
          </p>
          <ErrorBox error={me.error} retry={() => void me.refetch()} />
        </section>
      </main>
    );
  if (expired || !me.data)
    return (
      <Login
        onLogin={() => {
          setExpired(false);
          void client.invalidateQueries({ queryKey: ["me"] });
        }}
      />
    );
  setCSRF(me.data.csrf_token);
  return (
    <Shell
      user={me.data}
      onLogout={() => {
        setExpired(true);
        client.clear();
      }}
    />
  );
}
function Login({ onLogin }: { onLogin: () => void }) {
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  return (
    <main className="login">
      <section className="login-story">
        <div className="brand">
          <span className="brand-mark">С</span> стадо
          <span className="brand-caption">мониторинг животных</span>
        </div>
        <span className="eyebrow">ДАННЫЕ ДЛЯ ВНИМАТЕЛЬНОЙ РАБОТЫ</span>
        <h1>
          Всё стадо.
          <br />В поле зрения.
        </h1>
        <p>Показатели, наблюдения и события — в одном рабочем пространстве.</p>
        <p className="disclosure">
          Учебный проект · Синтетическая телеметрия
          <br />
          Анализ аномалий не является диагнозом.
        </p>
      </section>
      <section className="login-form">
        <span className="eyebrow">РАБОЧЕЕ ПРОСТРАНСТВО</span>
        <h2>Добро пожаловать</h2>
        <p>Войдите, чтобы продолжить наблюдение.</p>
        <ValidatedForm
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError(undefined);
            const f = new FormData(e.currentTarget);
            try {
              await api("/auth/login", "POST", {
                username: f.get("username"),
                password: f.get("password"),
              });
              onLogin();
            } catch (err) {
              setError(err);
            } finally {
              setBusy(false);
            }
          }}
        >
          <label>
            Логин
            <input name="username" autoComplete="username" required autoFocus />
          </label>
          <div className="field">
            <label htmlFor="login-password">Пароль</label>
            <div className="password-control">
              <input
                id="login-password"
                type={showPassword ? "text" : "password"}
                name="password"
                autoComplete="current-password"
                required
              />
              <button
                type="button"
                aria-label={showPassword ? "Скрыть пароль" : "Показать пароль"}
                aria-pressed={showPassword}
                onClick={() => setShowPassword(!showPassword)}
              >
                <Icon name="eye" />
              </button>
            </div>
          </div>
          <ErrorBox error={error} />
          <button className="primary" disabled={busy}>
            {busy ? "Вход…" : "Войти в систему"}
          </button>
        </ValidatedForm>
        <small>Доступ предоставляется администратором фермы.</small>
      </section>
    </main>
  );
}
function Shell({ user, onLogout }: { user: Identity; onLogout: () => void }) {
  const [farm, setFarm] = useState(user.farms[0] || "");
  const readings = useRef<{ farm: string; rows: LiveReading[] }>({ farm: "", rows: [] });
  const [connected, setConnected] = useState(false);
  const [menu, setMenu] = useState(false);
  const client = useQueryClient();
  const menuButton = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const [logoutError, setLogoutError] = useState<unknown>();
  const [loggingOut, setLoggingOut] = useState(false);
  const location = useLocation();
  useEffect(() => {
    readings.current = { farm, rows: [] };
    let disposed = false;
    let socket: WebSocket | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let retry = 0;
    const dirty = new Set<string>();
    let historyDirty = false;
    let lastHistoryRefresh = -Infinity;
    const all = [
      "cows",
      "cow",
      "overview",
      "alert-ranking",
      "history",
      "records",
      "alerts",
      "alert",
      "simulations",
      "animals",
      "users",
    ];
    const refresh = () => {
      const now = performance.now();
      if (historyDirty && now - lastHistoryRefresh >= 30_000) {
        dirty.add("history");
      }
      if (dirty.has("history")) {
        historyDirty = false;
        lastHistoryRefresh = now;
      }
      if (dirty.size) {
        const keys = new Set(dirty);
        dirty.clear();
        void client.invalidateQueries({
          predicate: (q) => keys.has(String(q.queryKey[0])),
        });
      }
    };
    const interval = setInterval(refresh, 1000);
    const connect = () => {
      if (disposed) return;
      socket = new WebSocket(
        `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}/api/v1/stream?farm_id=${encodeURIComponent(farm)}`,
      );
      socket.onopen = () => {
        retry = 0;
        setConnected(true);
        all.forEach((key) => dirty.add(key));
      };
      socket.onmessage = (message) => {
        if (disposed) return;
        try {
          const batch: LiveReading[] = [];
          const parsed = JSON.parse(message.data);
          for (const event of Array.isArray(parsed) ? parsed : [parsed]) {
            const type = String(event.type);
            if (type.startsWith("telemetry.")) historyDirty = true;
            if (type === "alert.created.v1") dirty.add("alert-ranking");
            const row = event.data?.measurement;
            if (user.role === "admin" && type === "telemetry.update.v1" &&
                event.data?.farm_id === farm && typeof row?.event_id === "string") {
              batch.push(row);
            }
            const keys = type.startsWith("telemetry.")
              ? ["cows", "cow", "overview"]
              : type.startsWith("simulation.")
                ? ["simulations"]
                : type.startsWith("manual_measurement.")
                  ? ["records", "history", "overview"]
                  : ["cows", "cow", "overview", "records", "alerts", "alert"];
            keys.forEach((key) => dirty.add(key));
          }
          if (batch.length) {
            const unique = new Map<string, LiveReading>();
            for (const row of [...batch.reverse(), ...readings.current.rows]) {
              if (!unique.has(row.event_id)) unique.set(row.event_id, row);
              if (unique.size === 100) break;
            }
            readings.current = { farm, rows: [...unique.values()] };
          }
        } catch {
          all.forEach((key) => dirty.add(key));
        }
      };
      socket.onerror = () => socket?.close();
      socket.onclose = () => {
        setConnected(false);
        if (!disposed)
          timer = setTimeout(
            connect,
            Math.min(30000, 1000 * 2 ** retry++) + Math.random() * 500,
          );
      };
    };
    connect();
    return () => {
      disposed = true;
      clearTimeout(timer);
      clearInterval(interval);
      socket?.close();
    };
  }, [farm, client, user.role]);
  useEffect(() => {
    const fromKeyboardNavigation =
      document.activeElement?.matches(":focus-visible") &&
      document.activeElement.closest(".sidebar");
    setMenu(false);
    window.scrollTo(0, 0);
    if (fromKeyboardNavigation)
      requestAnimationFrame(() => {
        const heading = document.querySelector<HTMLElement>("#main-content h1");
        heading?.setAttribute("tabindex", "-1");
        heading?.focus({ preventScroll: true });
      });
  }, [location.pathname]);
  useEffect(() => {
    if (!menu) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusFrame = requestAnimationFrame(() =>
      sidebar.current?.querySelector<HTMLElement>("a,button")?.focus(),
    );
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenu(false);
        requestAnimationFrame(() => menuButton.current?.focus());
      }
      if (event.key === "Tab") {
        const nodes =
          sidebar.current?.querySelectorAll<HTMLElement>("a, button");
        if (!nodes?.length) return;
        const first = nodes[0],
          last = nodes[nodes.length - 1];
        if (!sidebar.current?.contains(document.activeElement)) {
          event.preventDefault();
          first.focus();
        } else if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", handler);
    const media = window.matchMedia("(min-width: 801px)");
    const resize = () => {
      if (media.matches) setMenu(false);
    };
    media.addEventListener("change", resize);
    return () => {
      cancelAnimationFrame(focusFrame);
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", handler);
      media.removeEventListener("change", resize);
    };
  }, [menu]);
  const admin = user.role === "admin";
  return (
    <div className="shell">
      <a className="skip-link" href="#main-content" tabIndex={menu ? -1 : 0}>
        Перейти к содержимому
      </a>
      {menu && (
        <button
          className="menu-backdrop"
          tabIndex={-1}
          aria-label="Закрыть меню"
          onClick={() => {
            setMenu(false);
            requestAnimationFrame(() => menuButton.current?.focus());
          }}
        />
      )}
      <aside
        ref={sidebar}
        id="main-navigation"
        aria-label="Основная навигация"
        className={menu ? "sidebar open" : "sidebar"}
      >
        <button
          className="mobile-menu close-menu"
          onClick={() => {
            setMenu(false);
            requestAnimationFrame(() => menuButton.current?.focus());
          }}
          aria-label="Закрыть меню"
        >
          <Icon name="close" />
        </button>
        <NavLink to="/" className="brand">
          <span className="brand-mark">С</span> стадо
        </NavLink>
        <div className="sidebar-caption">МОНИТОРИНГ ЖИВОТНЫХ</div>
        <nav>
          <NavLink to="/" end>
            <Icon name="overview" /> <span>Обзор стада</span>
          </NavLink>
          <NavLink to="/monitor">
            <Icon name="monitor" /> <span>Монитор</span>
          </NavLink>
          <NavLink to="/records">
            <Icon name="records" /> <span>Ручные записи</span>
          </NavLink>
          <NavLink to="/alerts">
            <Icon name="alerts" /> <span>Уведомления</span>
          </NavLink>
          {admin && (
            <>
              <span className="nav-section">УПРАВЛЕНИЕ</span>
              <NavLink to="/simulations">
                <Icon name="simulations" /> <span>Симуляции</span>
              </NavLink>
              <NavLink to="/animals">
                <Icon name="animals" /> <span>Животные</span>
              </NavLink>
              <NavLink to="/users">
                <Icon name="users" /> <span>Пользователи</span>
              </NavLink>
            </>
          )}
        </nav>
        <div className="sidebar-bottom">
          <span className="demo-label">УЧЕБНЫЙ ПРОЕКТ</span>
          <p>
            Синтетические данные.
            <br />
            Аномалия — повод для проверки,
            <br />
            не медицинский диагноз.
          </p>
        </div>
      </aside>
      <div className="workspace" inert={menu}>
        <header className="topbar">
          <div className="topbar-inner">
            <button
              ref={menuButton}
              className="mobile-menu"
              aria-expanded={menu}
              aria-controls="main-navigation"
              onClick={() => setMenu(!menu)}
              aria-label="Открыть меню"
            >
              <Icon name="menu" />
            </button>
            <select
              aria-label="Ферма"
              value={farm}
              onChange={(e) => setFarm(e.target.value)}
            >
              {user.farms.map((f) => (
                <option key={f} value={f}>
                  {farmName(f)}
                </option>
              ))}
            </select>
            <span
              role="status"
              title={connected ? "Поток подключён" : "Переподключение…"}
              className={"connection " + (connected ? "online" : "")}
            >
              {connected ? "Поток подключён" : "Переподключение…"}
            </span>
            <div className="user">
              <span className="avatar">{user.username[0].toUpperCase()}</span>
              <span>
                {user.username}
                <small>{admin ? "Администратор" : "Оператор"}</small>
              </span>
            </div>
            <button
              className="quiet"
              disabled={loggingOut}
              onClick={async () => {
                setLoggingOut(true);
                setLogoutError(undefined);
                try {
                  await api("/auth/logout", "POST");
                  onLogout();
                } catch (error) {
                  setLogoutError(error);
                } finally {
                  setLoggingOut(false);
                }
              }}
            >
              {loggingOut ? "Выход…" : "Выйти"}
            </button>
          </div>
        </header>
        <main className="content" id="main-content" tabIndex={-1}>
          <ErrorBox error={logoutError} />
          <Routes>
            <Route path="/" element={<OverviewPage farm={farm} key={farm} />} />
            <Route
              path="/monitor"
              element={<Monitor farm={farm} key={farm} />}
            />
            <Route
              path="/cows/:id"
              element={<CowDetail key={location.pathname} />}
            />
            <Route
              path="/records"
              element={<ManualPage farm={farm} key={farm} />}
            />
            <Route
              path="/alerts"
              element={<AlertsPage farm={farm} key={farm} />}
            />
            {admin && (
              <>
                <Route
                  path="/simulations"
                  element={<SimulationsPage farm={farm} key={farm} readings={readings} connected={connected} />}
                />
                <Route
                  path="/animals"
                  element={<AnimalsPage farm={farm} key={farm} />}
                />
                <Route path="/users" element={<UsersPage user={user} />} />
              </>
            )}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
        <footer>
          Стадо · Учебная система мониторинга{" "}
          <span>Время отображается в часовом поясе устройства</span>
        </footer>
      </div>
    </div>
  );
}
