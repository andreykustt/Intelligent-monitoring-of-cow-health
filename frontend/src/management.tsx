import { useEffect, useRef, useState, type RefObject } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { SimulationLog, type LiveReading } from "./simulation-log";
import type { components as ApiSchema } from "./api-schema";
import { Link } from "react-router-dom";
import {
  api,
  type Alert,
  type Page,
  type SimConfig,
  type Simulation,
  type Identity,
  type User,
  type Cow,
  metricNames,
  time,
  number,
  farmName,
  scenarioNames,
} from "./api";
import {
  Badge,
  ErrorBox,
  Empty,
  Pager,
  Loading,
  Updated,
  ValidatedForm,
  useDebounced,
} from "./components";
export function AlertsPage({ farm }: { farm: string }) {
  const [state, setState] = useState("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState<unknown>();
  const [selected, setSelected] = useState("");
  const [note, setNote] = useState("");
  const [acting, setActing] = useState(false);
  const [actionSuccess, setActionSuccess] = useState("");
  const [bulkError, setBulkError] = useState<unknown>();
  const [bulkSuccess, setBulkSuccess] = useState("");
  const client = useQueryClient();
  const q = useQuery({
    queryKey: ["alerts", farm, state, page],
    queryFn: () =>
      api<Page<Alert>>(`/alerts?farm_id=${farm}&state=${state}&page=${page}`),
  });
  const detail = useQuery({
    queryKey: ["alert", selected],
    queryFn: () => api<ApiSchema["schemas"]["AlertDetail"]>("/alerts/" + selected),
    enabled: !!selected,
  });
  function refreshAlerts() {
    return client.invalidateQueries({
      predicate: (query) =>
        ["alerts", "alert", "overview", "records"].includes(String(query.queryKey[0])),
    });
  }
  async function resolveAll() {
    if (!window.confirm("Закрыть все открытые и подтверждённые уведомления на выбранной ферме? Закрытые уведомления останутся в истории.")) return;
    setActing(true);
    setBulkError(undefined);
    setBulkSuccess("");
    try {
      const result = await api<ApiSchema["schemas"]["ResolveAlertsResult"]>(
        "/alerts/resolve-all", "POST", { farm_id: farm },
      );
      setSelected("");
      setPage(1);
      setBulkSuccess(result.resolved_count
        ? `Закрыто уведомлений: ${result.resolved_count}`
        : "На ферме нет незакрытых уведомлений");
      await refreshAlerts();
    } catch (e) {
      setBulkError(e);
    } finally {
      setActing(false);
    }
  }
  async function act(id: string, action: string) {
    setError(undefined);
    setActing(true);
    setActionSuccess("");
    try {
      await api(`/alerts/${id}/${action}`, "POST", { note });
      setNote("");
      setActionSuccess(
        action === "resolve"
          ? "Уведомление закрыто"
          : "Уведомление подтверждено",
      );
      await refreshAlerts();
    } catch (e) {
      setError(e);
    } finally {
      setActing(false);
    }
  }
  return (
    <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">ТРЕБУЕТ ВНИМАНИЯ</span>
          <h1>Уведомления</h1>
          <p>
            Необычные изменения показателей. Каждое событие требует проверки.
          </p>
        </div>
      </div>
      <section className="panel">
        <div className="toolbar">
          <select
            aria-label="Состояние уведомления"
            value={state}
            onChange={(e) => {
              setState(e.target.value);
              setPage(1);
            }}
          >
            <option value="">Все состояния</option>
            <option value="open">Открытые</option>
            <option value="acknowledged">Подтверждённые</option>
            <option value="resolved">Закрытые</option>
          </select>
          <button type="button" disabled={acting || !farm} onClick={() => void resolveAll()}>
            Закрыть все незакрытые
          </button>
        </div>
        <ErrorBox error={bulkError} />
        {bulkSuccess && <p className="success" role="status">{bulkSuccess}</p>}
        <ErrorBox error={q.error} retry={() => void q.refetch()} />
        {q.isPending ? (
          <p>Загрузка…</p>
        ) : q.isError && !q.data ? null : !q.data?.items.length ? (
          <Empty>Уведомлений пока нет</Empty>
        ) : (
          q.data.items.map((a) => (
            <article className="record" key={a.id}>
              <div className="section-heading">
                <Link to={"/cows/" + a.cow_id}>{a.cow_id}</Link>
                <Badge status={a.state} />
              </div>
              <h3>Необычное сочетание показателей</h3>
              <p>Последнее обнаружение: {time(a.last_seen)}</p>
              <button
                aria-expanded={selected === a.id}
                aria-controls={"alert-" + a.id}
                onClick={() => {
                  setSelected(selected === a.id ? "" : a.id);
                  setNote("");
                  setError(undefined);
                  setActionSuccess("");
                }}
              >
                Подробности и действия
              </button>
              {selected === a.id && (
                <div className="alert-detail" id={"alert-" + a.id}>
                  {detail.isPending && <Loading />}
                  <ErrorBox
                    error={detail.error}
                    retry={() => void detail.refetch()}
                  />
                  <ErrorBox error={error} />
                  {actionSuccess && (
                    <p className="success" role="status">
                      {actionSuccess}
                    </p>
                  )}
                  {detail.data && <AlertSummary prediction={detail.data.prediction} />}
                  {a.state !== "resolved" && (
                    <>
                      <label>
                        Комментарий
                        <textarea
                          value={note}
                          onChange={(e) => setNote(e.target.value)}
                          placeholder="Что проверено или предпринято"
                        />
                      </label>
                      <div className="actions">
                        {a.state === "open" && (
                          <button
                            disabled={acting}
                            onClick={() => void act(a.id, "acknowledge")}
                          >
                            Подтвердить
                          </button>
                        )}
                        <button
                          disabled={acting || !note.trim()}
                          onClick={() => void act(a.id, "resolve")}
                        >
                          Закрыть с комментарием
                        </button>
                      </div>
                    </>
                  )}
                  {detail.data?.actions.map((x, i) => (
                    <p key={i}>
                      {time(x.created_at)} ·{" "}
                      {(
                        {
                          acknowledge: "Подтверждено",
                          resolve: "Закрыто",
                          created: "Создано",
                        } as Record<string, string>
                      )[x.action] || x.action}{" "}
                      · {x.note}
                    </p>
                  ))}
                </div>
              )}
            </article>
          ))
        )}
        <Pager page={page} total={q.data?.total || 0} onChange={setPage} />
      </section>
    </>
  );
}
const analysisUnits: Record<string, string> = {
  body_temperature_c: "°C",
  heart_rate_bpm: "уд/мин",
};
function AlertSummary({ prediction }: { prediction: ApiSchema["schemas"]["AlertPrediction"] }) {
  const metrics = prediction.metric_summary;
  const score = prediction.anomaly_score;
  return (
    <>
      <h4>Почему сработало уведомление</h4>
      {score !== null && score > 0 && prediction.status === "anomaly" && (
        <>
          {prediction.model_version === "synthetic-lof-v1" && (
            <p>В обучающих данных вокруг этого сочетания показателей плотность похожих окон оказалась ниже, чем вокруг его ближайших соседей.</p>
          )}
          <p>
            Оценка аномальности за этот период —{" "}
            <strong>{score < 0.0001 ? "менее 0,0001" : number(score, 4)}</strong>.
            Модель отметила аномалию, потому что оценка превысила порог срабатывания (0).
          </p>
        </>
      )}
      <p>
        Измерения с {time(prediction.window_start)} до {time(prediction.window_end)}.
      </p>
      {metrics?.length ? (
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Показатели, использованные при анализе">
          <table>
            <thead>
              <tr><th scope="col">Показатель</th><th scope="col">Среднее</th><th scope="col">Разброс¹</th><th scope="col">Как менялся</th></tr>
            </thead>
            <tbody>
              {metrics.map((metric) => {
                const unit = analysisUnits[metric.metric_type];
                const hourlyChange = metric.slope_per_minute * 60;
                const change = number(Math.abs(hourlyChange), 3);
                return (
                  <tr key={metric.metric_type}>
                    <th scope="row">{metricNames[metric.metric_type] ?? metric.metric_type}</th>
                    <td>{number(metric.mean, 3)} {unit}</td>
                    <td>{number(metric.stddev, 4)} {unit}</td>
                    <td>
                      {change === "0" ? "Почти без изменений" :
                        `${hourlyChange > 0 ? "Рост" : "Снижение"} примерно на ${change}${unit ? ` ${unit}` : ""} за час`}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="technical-details">¹ Типичный разброс минутных значений вокруг среднего. Изменение за час оценено по общему тренду.</p>
        </div>
      ) : (
        <p>Для этого уведомления значения, использованные при анализе, не были сохранены.</p>
      )}
    </>
  );
}

const defaultConfig: SimConfig = {
  cow_count: 200,
  metrics_enabled: Object.keys(metricNames),
  interval_ms_by_metric: Object.fromEntries(
    Object.keys(metricNames).map((m) => [m, 5000]),
  ),
  duration_seconds: 7200,
  mode: "synthetic",
  playback_speed: 1,
  scenario: "normal",
  seed: 42,
};
export function SimulationsPage({ farm, readings, connected }: {
  farm: string;
  readings: RefObject<{ farm: string; rows: LiveReading[] }>;
  connected: boolean;
}) {
  const [page, setPage] = useState(1);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<Simulation>();
  const [creating, setCreating] = useState(false);
  const [commands, setCommands] = useState<
    Record<string, { target: string; at: number }>
  >({});
  const [commandErrors, setCommandErrors] = useState<Record<string, unknown>>(
    {},
  );
  const formRef = useRef<HTMLDivElement>(null);
  const [interval, setIntervalValue] = useState(5000);
  const [mode, setMode] = useState("synthetic");
  const client = useQueryClient();
  const q = useQuery({
    queryKey: ["simulations", farm, page],
    queryFn: () =>
      api<Page<Simulation>>(
        "/simulations?farm_id=" + encodeURIComponent(farm) + "&page=" + page,
      ),
    refetchInterval: 3000,
  });
  useEffect(() => {
    setCommands((old) =>
      Object.fromEntries(
        Object.entries(old).filter(
          ([id, command]) =>
            !q.data?.items.some(
              (s) =>
                s.id === id &&
                (s.state === command.target ||
                  ["failed", "completed"].includes(s.state)),
            ),
        ),
      ),
    );
  }, [q.data]);
  useEffect(() => {
    if (edit || creating)
      requestAnimationFrame(() =>
        formRef.current?.querySelector<HTMLElement>("input,select")?.focus(),
      );
  }, [edit, creating]);
  async function command(id: string, action: string) {
    setCommandErrors((old) => ({ ...old, [id]: undefined }));
    setCommands((old) => ({
      ...old,
      [id]: {
        target: (
          { pause: "paused", resume: "running", stop: "stopped" } as Record<
            string,
            string
          >
        )[action],
        at: Date.now(),
      },
    }));
    try {
      await api(`/simulations/${id}/${action}`, "POST");
      await client.invalidateQueries({ queryKey: ["simulations"] });
    } catch (e) {
      setCommands((old) => {
        const next = { ...old };
        delete next[id];
        return next;
      });
      setCommandErrors((old) => ({ ...old, [id]: e }));
    }
  }
  return (
    <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">ИСТОЧНИК ДАННЫХ</span>
          <h1>Симуляции</h1>
          <p>Управление учебной телеметрией без подключения оборудования.</p>
        </div>
        <button
          className="primary"
          aria-expanded={creating || !!edit}
          aria-controls="simulation-form"
          onClick={() => {
            setCreating(true);
            setEdit(undefined);
            setMode("synthetic");
            setIntervalValue(5000);
            setError(undefined);
          }}
        >
          Новая симуляция
        </button>
      </div>
      {(creating || edit) && (
        <section className="panel" id="simulation-form">
          <div ref={formRef}>
            <h2>{edit ? "Изменение конфигурации" : "Новая симуляция"}</h2>
            <ValidatedForm
              key={edit?.id || "new"}
              onSubmit={async (e) => {
                e.preventDefault();
                setError(undefined);
                setBusy(true);
                const f = new FormData(e.currentTarget);
                try {
                  const config: SimConfig = {
                    ...defaultConfig,
                    cow_count: Number(f.get("count")),
                    duration_seconds: Number(f.get("duration")),
                    scenario: String(
                      f.get("scenario"),
                    ) as SimConfig["scenario"],
                    mode: mode as SimConfig["mode"],
                    seed: Number(f.get("seed")),
                    metrics_enabled: f.getAll("metrics").map(String),
                    interval_ms_by_metric: Object.fromEntries(
                      f
                        .getAll("metrics")
                        .map((m) => [
                          String(m),
                          Number(f.get("interval_" + m)),
                        ]),
                    ),
                    playback_speed: Number(f.get("speed") || 1),
                    replay:
                      mode === "replay"
                        ? JSON.parse(String(f.get("replay")))
                        : undefined,
                  };
                  await api(
                    edit ? `/simulations/${edit.id}/config` : "/simulations",
                    edit ? "PATCH" : "POST",
                    edit ? config : { farm_id: farm, config },
                  );
                  setEdit(undefined);
                  setCreating(false);
                  await client.invalidateQueries({ queryKey: ["simulations"] });
                } catch (err) {
                  setError(err);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <div className="form-grid">
                <label>
                  Животных
                  <input
                    type="number"
                    name="count"
                    min={1}
                    max={1000}
                    defaultValue={edit?.config.cow_count || 200}
                    readOnly={!!edit}
                    required
                  />
                </label>
                <label>
                  Длительность, секунд
                  <input
                    type="number"
                    name="duration"
                    min={1}
                    max={86400}
                    defaultValue={edit?.config.duration_seconds || 7200}
                    required
                  />
                </label>
                <label>
                  Сценарий
                  <select
                    name="scenario"
                    defaultValue={edit?.config.scenario || "normal"}
                  >
                    <option value="normal">Обычные колебания</option>
                    <option value="anomaly">Устойчивые отклонения</option>
                    <option value="missing">Пропуски показателей</option>
                  </select>
                </label>
                <label>
                  Режим
                  <select
                    value={mode}
                    disabled={!!edit}
                    onChange={(e) => setMode(e.target.value)}
                  >
                    <option value="synthetic">Генерация</option>
                    <option value="replay">Повтор истории</option>
                  </select>
                </label>
              </div>
              <details className="advanced-settings">
                <summary>
                  Расширенные настройки: воспроизводимость и частоты
                </summary>
                <div className="form-grid two-columns">
                  <label>
                    Начальное число генератора (seed)
                    <input
                      type="number"
                      name="seed"
                      defaultValue={edit?.config.seed ?? 42}
                      readOnly={!!edit}
                      aria-describedby="simulation-seed-help"
                    />
                    <small id="simulation-seed-help">
                      Задаёт последовательность случайных значений при создании запуска.
                      При одинаковых настройках используйте то же число для повторения последовательности или другое целое число для её смены.
                      По умолчанию 42. У действующего запуска число фиксировано. При повторе истории оно не используется.
                    </small>
                  </label>
                  <label>
                    Общий интервал, мс
                    <input
                      type="number"
                      value={interval}
                      min={1000}
                      max={3600000}
                      onChange={(e) => setIntervalValue(Number(e.target.value))}
                    />
                  </label>
                </div>
                <div className="metric-options">
                  {Object.entries(metricNames).map(([key, label]) => (
                    <div key={key} className="metric-option">
                      <label className="check">
                        <input
                          type="checkbox"
                          name="metrics"
                          value={key}
                          defaultChecked={
                            edit
                              ? edit.config.metrics_enabled.includes(key)
                              : true
                          }
                        />
                        {label}
                      </label>
                      <label className="interval-field">
                        <span className="sr-only">Интервал: {label}</span>
                        <input
                          aria-label={"Интервал: " + label}
                          key={key + interval + edit?.id}
                          type="number"
                          name={"interval_" + key}
                          min={1000}
                          max={3600000}
                          defaultValue={
                            edit?.config.interval_ms_by_metric[key] || interval
                          }
                        />
                        <small>мс</small>
                      </label>
                    </div>
                  ))}
                </div>
              </details>
              {mode === "replay" && (
                <>
                  <label>
                    Скорость воспроизведения
                    <input
                      name="speed"
                      type="number"
                      min={0.01}
                      max={100}
                      step="any"
                      defaultValue={1}
                    />
                  </label>
                  <label>
                    Записи JSON (до 1000)
                    <textarea
                      name="replay"
                      required
                      placeholder='[{"cow_id":"COW-001","metric_type":"body_temperature_c","value":38.6,"recorded_at":"2026-11-11T10:00:00Z"}]'
                    />
                  </label>
                </>
              )}
              <ErrorBox error={error} />
              <div className="actions">
                <button className="primary" disabled={busy}>
                  {busy
                    ? "Отправка…"
                    : edit
                      ? "Изменить конфигурацию"
                      : "Запустить симуляцию"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEdit(undefined);
                    setCreating(false);
                    setError(undefined);
                  }}
                >
                  Отмена
                </button>
              </div>
            </ValidatedForm>
          </div>
        </section>
      )}
      <section className="panel">
        <h2>Запуски</h2>
        <ErrorBox error={q.error} retry={() => void q.refetch()} />
        {q.isPending && <Loading />}
        <Updated at={q.dataUpdatedAt} />
        {q.data?.items.length ? (
          q.data.items.map((s) => (
            <article className="record" key={s.id}>
              <div className="section-heading">
                <strong>
                  {number(s.config.cow_count, 0)} животных ·{" "}
                  {scenarioNames[s.config.scenario]}
                </strong>
                <Badge status={s.state} />
              </div>
              <small>{time(s.created_at)}</small>
              <p>
                Отправлено событий: {String(s.progress.sent || 0)} · повторов:{" "}
                {String(s.progress.retries || 0)} · время:{" "}
                {String(s.progress.elapsed_seconds || 0)} с
              </p>
              <details className="technical-details">
                <summary>Идентификатор запуска</summary>
                <code>{s.id}</code>
              </details>
              <ErrorBox error={commandErrors[s.id]} />
              {commands[s.id] && (
                <p className="note" role="status">
                  {Date.now() - commands[s.id].at > 15000
                    ? "Применение занимает больше времени. Обновите статус запуска."
                    : "Команда отправлена. Ожидаем подтверждения симулятора…"}
                  <button onClick={() => void q.refetch()}>
                    Обновить статус
                  </button>
                </p>
              )}
              <div className="actions">
                {s.state === "running" && (
                  <button
                    disabled={!!commands[s.id]}
                    onClick={() => void command(s.id, "pause")}
                  >
                    Пауза
                  </button>
                )}
                {s.state === "paused" && (
                  <button
                    disabled={!!commands[s.id]}
                    onClick={() => void command(s.id, "resume")}
                  >
                    Продолжить
                  </button>
                )}
                {["running", "paused"].includes(s.state) && (
                  <>
                    <button
                      disabled={!!commands[s.id]}
                      onClick={() => void command(s.id, "stop")}
                    >
                      Остановить
                    </button>
                    <button
                      disabled={!!commands[s.id]}
                      onClick={() => {
                        setEdit(s);
                        setCreating(false);
                        setError(undefined);
                        setMode(s.config.mode);
                        setIntervalValue(5000);
                        formRef.current?.scrollIntoView({ block: "start" });
                      }}
                    >
                      Настроить
                    </button>
                  </>
                )}
              </div>
            </article>
          ))
        ) : q.isSuccess ? (
          <Empty description="Создайте запуск кнопкой «Новая симуляция».">
            Симуляций пока нет
          </Empty>
        ) : null}
        <Pager page={page} total={q.data?.total || 0} onChange={setPage} />
      </section>
      <SimulationLog farm={farm} readings={readings} connected={connected} />
    </>
  );
}
export function AnimalsPage({ farm }: { farm: string }) {
  const [error, setError] = useState<unknown>();
  const [saved, setSaved] = useState(false);
  const [removing, setRemoving] = useState<string>();
  const [removed, setRemoved] = useState("");
  const [removeError, setRemoveError] = useState<unknown>();
  const [editing, setEditing] = useState<Cow>();
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounced(search);
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const client = useQueryClient();
  useEffect(() => {
    if (editing)
      requestAnimationFrame(() =>
        formRef.current
          ?.querySelector<HTMLElement>("input:not([readonly]),select")
          ?.focus(),
      );
  }, [editing]);
  const q = useQuery({
    queryKey: ["animals", farm, page, debouncedSearch],
    queryFn: () =>
      api<Page<Cow>>(
        `/cows?farm_id=${farm}&page=${page}&q=${encodeURIComponent(debouncedSearch)}`,
      ),
  });
  async function removeCow(cow: Cow) {
    if (
      !window.confirm(
        `Удалить из стада животное ${cow.id} · ${cow.name}? История наблюдений сохранится.`,
      )
    )
      return;
    setRemoving(cow.id);
    setRemoved("");
    setRemoveError(undefined);
    try {
      await api<ApiSchema["schemas"]["OK"]>(
        "/cows/" + encodeURIComponent(cow.id),
        "DELETE",
      );
      if (editing?.id === cow.id) {
        setEditing(undefined);
        setSaved(false);
        setError(undefined);
      }
      setRemoved(cow.id);
      if (page > 1 && q.data?.items.length === 1) setPage(page - 1);
      await Promise.all(
        ["animals", "cows", "cow-options", "overview", "cow"].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      );
    } catch (err) {
      setRemoveError(err);
    } finally {
      setRemoving(undefined);
    }
  }

  return (
    <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">СПРАВОЧНИК</span>
          <h1>Животные</h1>
          <p>Регистрация, редактирование и удаление животных из стада.</p>
        </div>
      </div>
      <section className="panel">
        <h2>{editing ? "Изменить животное" : "Добавить животное"}</h2>
        <ValidatedForm
          onChange={() => {
            setSaved(false);
            setError(undefined);
          }}
          ref={formRef}
          key={editing?.id || "new"}
          onSubmit={async (e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const f = new FormData(form);
            setBusy(true);
            setError(undefined);
            try {
              await api(
                "/cows" + (editing ? "/" + encodeURIComponent(editing.id) : ""),
                editing ? "PATCH" : "POST",
                { id: f.get("id"), name: f.get("name"), farm_id: farm },
              );
              setSaved(true);
              setEditing(undefined);
              form.reset();
              await client.invalidateQueries({ queryKey: ["animals"] });
            } catch (err) {
              setError(err);
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="form-grid two-columns">
            <label>
              Номер животного
              <input
                name="id"
                defaultValue={editing?.id}
                readOnly={!!editing}
                required
                maxLength={64}
              />
            </label>
            <label>
              Имя
              <input
                name="name"
                defaultValue={editing?.name}
                required
                maxLength={120}
              />
            </label>
          </div>
          <ErrorBox error={error} />
          {saved && (
            <p className="success" role="status">
              Данные сохранены
            </p>
          )}
          <div className="actions">
            <button className="primary" disabled={busy || !!removing}>
              {busy ? "Сохранение…" : "Сохранить"}
            </button>
            {editing && (
              <button type="button" onClick={() => setEditing(undefined)}>
                Отмена
              </button>
            )}
          </div>
        </ValidatedForm>
      </section>
      <section className="panel">
        <input
          placeholder="Поиск животных…"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
          aria-label="Поиск животных"
        />
        <ErrorBox error={q.error} retry={() => void q.refetch()} />
        <ErrorBox error={removeError} />
        {removed && (
          <p className="success" role="status">
            Животное {removed} удалено из стада.{" "}
            <Link to={"/cows/" + encodeURIComponent(removed)}>
              Открыть историю
            </Link>
          </p>
        )}
        {q.isPending && <Loading />}
        {q.isSuccess && !q.data.items.length && <Empty />}
        {q.data?.items.map((c) => (
          <div className="summary-row" key={c.id}>
            <Link to={"/cows/" + encodeURIComponent(c.id)}>
              {c.id} · {c.name}
            </Link>
            <div className="actions">
              <button
                disabled={busy || !!removing}
                onClick={() => {
                  setEditing(c);
                  formRef.current?.scrollIntoView({ block: "start" });
                  setError(undefined);
                  setSaved(false);
                }}
              >
                Изменить
              </button>
              <button
                disabled={busy || !!removing}
                onClick={() => void removeCow(c)}
                aria-label={`Удалить из стада ${c.id}`}
              >
                {removing === c.id ? "Удаление…" : "Удалить из стада"}
              </button>
            </div>
          </div>
        ))}
        <Pager page={page} total={q.data?.total || 0} onChange={setPage} />
      </section>
    </>
  );
}
export function UsersPage({ user }: { user: Identity }) {
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<User>();
  const [error, setError] = useState<unknown>();
  const [reset, setReset] = useState("");
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState<unknown>();
  const [passwordSuccess, setPasswordSuccess] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const client = useQueryClient();
  useEffect(() => {
    if (editing)
      requestAnimationFrame(() =>
        formRef.current
          ?.querySelector<HTMLElement>("input:not([readonly]),select")
          ?.focus(),
      );
  }, [editing]);
  const q = useQuery({
    queryKey: ["users", page],
    queryFn: () => api<Page<User>>("/users?page=" + page),
  });
  return (
    <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">ДОСТУП</span>
          <h1>Пользователи</h1>
          <p>Роли и доступ к фермам.</p>
        </div>
      </div>
      <section className="panel">
        <h2>{editing ? "Изменение доступа" : "Новый пользователь"}</h2>
        <ValidatedForm
          onChange={() => {
            setSaved(false);
            setError(undefined);
          }}
          ref={formRef}
          key={editing?.id || "new"}
          onSubmit={async (e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const f = new FormData(form);
            setBusy(true);
            setError(undefined);
            setSaved(false);
            try {
              await api(
                "/users" + (editing ? "/" + editing.id : ""),
                editing ? "PATCH" : "POST",
                {
                  username: f.get("username"),
                  password: f.get("password") || "",
                  role: f.get("role"),
                  farms: f.getAll("farms"),
                  active: f.get("active") === "on",
                },
              );
              setEditing(undefined);
              setSaved(true);
              form.reset();
              await client.invalidateQueries({ queryKey: ["users"] });
            } catch (err) {
              setError(err);
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="form-grid">
            <label>
              Логин
              <input
                name="username"
                defaultValue={editing?.username}
                readOnly={!!editing}
                required
              />
            </label>
            {!editing && (
              <label>
                Пароль
                <input
                  name="password"
                  type="password"
                  minLength={12}
                  maxLength={72}
                  required
                  autoComplete="new-password"
                />
              </label>
            )}
            <label>
              Роль
              <select name="role" defaultValue={editing?.role || "operator"}>
                <option value="operator">Оператор</option>
                <option value="admin">Администратор</option>
              </select>
            </label>
          </div>
          <fieldset>
            <legend>Доступ к фермам</legend>
            <div className="actions">
              {user.farms.map((f) => (
                <label className="check" key={f}>
                  <input
                    type="checkbox"
                    name="farms"
                    value={f}
                    defaultChecked={editing ? editing.farms.includes(f) : true}
                  />
                  {farmName(f)}
                </label>
              ))}
              <label className="check">
                <input
                  type="checkbox"
                  name="active"
                  defaultChecked={editing?.active ?? true}
                />
                Активен
              </label>
            </div>
          </fieldset>
          {editing && (
            <p className="note">
              Изменение роли, ферм или блокировка завершит действующие сессии
              пользователя.
            </p>
          )}
          <ErrorBox error={error} />
          {saved && (
            <p className="success" role="status">
              Доступ сохранён
            </p>
          )}
          <div className="actions">
            <button className="primary" disabled={busy}>
              {busy ? "Сохранение…" : "Сохранить"}
            </button>
            {editing && (
              <button type="button" onClick={() => setEditing(undefined)}>
                Отмена
              </button>
            )}
          </div>
        </ValidatedForm>
      </section>
      <section className="panel">
        <ErrorBox error={q.error} retry={() => void q.refetch()} />
        {q.isPending && <Loading />}
        {q.isSuccess && !q.data.items.length && <Empty />}
        {q.data?.items.map((u) => (
          <article className="record user-row" key={u.id}>
            <div className="section-heading">
              <strong>{u.username}</strong>
              <span>
                {u.role === "admin" ? "Администратор" : "Оператор"} ·{" "}
                {u.active ? "Активен" : "Заблокирован"}
              </span>
            </div>
            <p>Фермы: {u.farms.map(farmName).join(", ")}</p>
            <div className="actions">
              <button
                onClick={() => {
                  setEditing(u);
                  formRef.current?.scrollIntoView({ block: "start" });
                  setError(undefined);
                }}
              >
                Изменить доступ
              </button>
              <button
                aria-expanded={reset === u.id}
                aria-controls={"password-" + u.id}
                onClick={() => {
                  setReset(reset === u.id ? "" : u.id);
                  setPasswordError(undefined);
                  setPasswordSuccess("");
                }}
              >
                Сбросить пароль
              </button>
            </div>
            {passwordSuccess === u.id && (
              <p className="success" role="status">
                Пароль изменён, сессии завершены
              </p>
            )}
            {reset === u.id && (
              <ValidatedForm
                id={"password-" + u.id}
                onSubmit={async (e) => {
                  e.preventDefault();
                  const form = e.currentTarget;
                  const f = new FormData(form);
                  setPasswordBusy(true);
                  setPasswordError(undefined);
                  try {
                    await api("/users/" + u.id + "/password", "POST", {
                      password: f.get("password"),
                    });
                    setReset("");
                    setPasswordSuccess(u.id);
                  } catch (err) {
                    setPasswordError(err);
                  } finally {
                    setPasswordBusy(false);
                  }
                }}
              >
                <label>
                  Новый пароль
                  <input
                    name="password"
                    type="password"
                    minLength={12}
                    maxLength={72}
                    required
                  />
                </label>
                <ErrorBox error={passwordError} />
                <p className="note">
                  Не менее 12 символов. После смены пароля действующие сессии
                  будут завершены.
                </p>
                <button disabled={passwordBusy}>
                  {passwordBusy
                    ? "Сохранение…"
                    : "Установить и отозвать сессии"}
                </button>
                <button type="button" onClick={() => setReset("")}>
                  Отмена
                </button>
              </ValidatedForm>
            )}
          </article>
        ))}
        <Pager page={page} total={q.data?.total || 0} onChange={setPage} />
      </section>
    </>
  );
}
