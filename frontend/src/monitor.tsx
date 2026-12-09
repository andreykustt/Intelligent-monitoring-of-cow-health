import { useEffect, useMemo, useRef, useState } from "react";
import {
  Link,
  useLocation,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  useReactTable,
  getCoreRowModel,
  flexRender,
  type ColumnDef,
} from "@tanstack/react-table";
import {
  api,
  type Cow,
  type AlertRankingEntry,
  type Page,
  type Overview,
  type Metric,
  type Point,
  type RecordEntry,
  type TimelineEntry,
  metricNames,
  time,
  number,
  farmName,
} from "./api";
import {
  Badge,
  AlertRankingChart,
  Chart,
  Empty,
  ErrorBox,
  Pager,
  Loading,
  Updated,
  Icon,
  useDebounced,
} from "./components";
import { ManualForm, kinds, fieldLabels, labTests } from "./manual";
export function OverviewPage({ farm }: { farm: string }) {
  const q = useQuery({
    queryKey: ["overview", farm],
    queryFn: () => api<Overview>("/analytics/overview?farm_id=" + farm),
  });
  return (
    <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">РАБОЧЕЕ ПРОСТРАНСТВО</span>
          <h1>Обзор стада</h1>
          <p>Главное о показателях и событиях на вашей ферме.</p>
        </div>
        <Link className="button primary" to="/monitor">
          Открыть монитор
        </Link>
      </div>
      <ErrorBox error={q.error} retry={() => void q.refetch()} />
      {q.isPending && <Loading />}
      <Updated at={q.dataUpdatedAt} />
      <div className="stats">
        {[
          ["Животных в стаде", q.data?.total, "Всего зарегистрировано"],
          ["С показаниями", q.data?.with_data, "Есть сохранённая телеметрия"],
          [
            "Обнаружены аномалии",
            q.data?.anomaly,
            "Последний результат анализа",
          ],
          ["Открытых уведомлений", q.data?.alerts, "Ожидают внимания"],
        ].map(([label, value, desc]) => (
          <Link
            className="stat"
            key={label}
            to={
              label === "Открытых уведомлений"
                ? "/alerts"
                : label === "Обнаружены аномалии"
                  ? "/monitor?status=anomaly"
                  : "/monitor"
            }
          >
            <span>{label}</span>
            <strong>{value ?? "—"}</strong>
            <small>{desc}</small>
          </Link>
        ))}
      </div>
      <div className="split">
        <section className="panel">
          <h2>Результаты анализа</h2>
          <p className="muted">Последние завершённые окна по животным</p>
          {[
            ["no_anomaly", q.data?.no_anomaly],
            ["anomaly", q.data?.anomaly],
            ["insufficient_data", q.data?.insufficient_data],
          ].map(([s, n]) => (
            <div className="summary-row" key={s}>
              <Badge status={String(s)} />
              <strong>{n ?? "—"}</strong>
            </div>
          ))}
          <p className="note">
            Отсутствие аномалии не является заключением о здоровье животного.
          </p>
        </section>
        <section className="panel">
          <h2>История показателей</h2>
          <History farm={farm} />
        </section>
      </div>
      <AlertRanking farm={farm} />
      <section className="banner">
        <span className="banner-icon">
          <Icon name="records" size={32} />
        </span>
        <div>
          <h3>Наблюдайте изменения, сохраняйте контекст</h3>
          <p>
            Добавляйте результаты доения и осмотров в карточках животных. Ручные
            записи дополняют телеметрию.
          </p>
        </div>
        <Link className="button" to="/records">
          Добавить запись
        </Link>
      </section>
    </>
  );
}

function AlertRanking({ farm }: { farm: string }) {
  const [period, setPeriod] = useState("24h");
  const ranking = useQuery({
    queryKey: ["alert-ranking", farm, period],
    queryFn: ({ signal }) =>
      api<AlertRankingEntry[]>(
        "/analytics/alert-ranking?" + new URLSearchParams({ farm_id: farm, period }),
        "GET",
        undefined,
        undefined,
        signal,
      ),
    refetchInterval: 60_000,
  });

  return (
    <section className="panel" aria-labelledby="alert-ranking-title">
      <div className="section-heading">
        <h2 id="alert-ranking-title">Коровы с наибольшим числом предупреждений</h2>
        <label>
          Период рейтинга
          <select value={period} onChange={(event) => setPeriod(event.target.value)}>
            <option value="24h">Последние 24 часа</option>
            <option value="7d">Последние 7 дней</option>
            <option value="30d">Последние 30 дней</option>
          </select>
        </label>
      </div>
      {ranking.isPending && <Loading>Загрузка рейтинга…</Loading>}
      <ErrorBox error={ranking.error} retry={() => void ranking.refetch()} />
      {ranking.data && (ranking.data.length > 0 ? (
        <AlertRankingChart rows={ranking.data} />
      ) : (
        <Empty description="Попробуйте выбрать более длинный период.">
          За этот период предупреждений нет
        </Empty>
      ))}
    </section>
  );
}

export function Monitor({ farm }: { farm: string }) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const page = Math.max(1, Number(params.get("page") || 1));
  const sort = params.get("sort") || "id";
  const search = params.get("q") || "";
  const status = params.get("status") || "";
  const debouncedSearch = useDebounced(search);
  const query = useQuery({
    queryKey: ["cows", farm, page, sort, debouncedSearch, status],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      api<Page<Cow>>(
        "/cows?" +
          new URLSearchParams({
            farm_id: farm,
            page: String(page),
            sort,
            q: debouncedSearch,
            status,
          }),
        "GET",
        undefined,
        undefined,
        signal,
      ),
  });
  const restoredScroll = useRef(false);
  useEffect(() => {
    if (location.state?.restore && query.data && !restoredScroll.current) {
      restoredScroll.current = true;
      requestAnimationFrame(() =>
        window.scrollTo(
          0,
          Number(
            sessionStorage.getItem("monitor-scroll:" + location.search) || 0,
          ),
        ),
      );
    }
  }, [location.state, location.search, query.data]);
  const update = (k: string, v: string) =>
    setParams(
      (p) => {
        p.set(k, v);
        if (k !== "page") p.set("page", "1");
        return p;
      },
      { replace: true },
    );
  const columns = useMemo<ColumnDef<Cow>[]>(
    () => [
      {
        accessorKey: "id",
        header: "Животное",
        cell: (c) => (
          <Link
            className="cow-link"
            to={"/cows/" + encodeURIComponent(c.row.original.id)}
            state={{
              from: location.pathname + location.search,
            }}
            onClick={() =>
              sessionStorage.setItem(
                "monitor-scroll:" + location.search,
                String(window.scrollY),
              )
            }
          >
            <span>
              {c.row.original.id}
              <small>{c.row.original.name}</small>
            </span>
          </Link>
        ),
      },
      {
        accessorKey: "status",
        header: "Анализ",
        cell: (c) => (
          <>
            <Badge status={c.row.original.status} />
            <small className="analysis-time">
              {c.row.original.analysis_delayed
                ? "Анализ задерживается · "
                : "Окно анализа · "}
              {time(c.row.original.analysis_at)}
            </small>
          </>
        ),
      },
      ...["body_temperature_c", "heart_rate_bpm", "activity_index"].map(
        (metric) => ({
          id: metric,
          header: metricNames[metric],
          cell: ({ row }: { row: { original: Cow } }) => {
            const m = row.original.latest[metric];
            return m ? (
              <span className={m.stale ? "stale" : ""}>
                {number(m.value, metric === "activity_index" ? 2 : 1)}{" "}
                <small>{m.unit}</small>
                {m.stale && <small className="block">Устарело</small>}
              </span>
            ) : (
              <span className="muted">Нет показаний</span>
            );
          },
        }),
      ),
    ],
    [location.pathname, location.search],
  );
  const table = useReactTable({
    data: query.data?.items || [],
    columns,
    getCoreRowModel: getCoreRowModel(),
    manualPagination: true,
    manualSorting: true,
  });
  return (
    <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">ТЕЛЕМЕТРИЯ</span>
          <h1>Монитор животных</h1>
          <p>Последние сохранённые показатели. Источник — симулятор.</p>
        </div>
        <span className="count-label">{query.data?.total ?? "—"} животных</span>
      </div>
      <section className="panel table-panel">
        <div className="toolbar">
          <input
            aria-label="Поиск животных"
            placeholder="Найти по номеру или имени…"
            value={search}
            onChange={(e) => update("q", e.target.value)}
          />
          <select
            aria-label="Статус анализа"
            value={status}
            onChange={(e) => update("status", e.target.value)}
          >
            <option value="">Все результаты анализа</option>
            <option value="anomaly">Аномалия</option>
            <option value="no_anomaly">Нет аномалии</option>
            <option value="insufficient_data">Недостаточно данных</option>
          </select>
          <select
            aria-label="Сортировка"
            value={sort}
            onChange={(e) => update("sort", e.target.value)}
          >
            <option value="id">Номер: по возрастанию</option>
            <option value="-id">Номер: по убыванию</option>
            <option value="name">По имени</option>
            <option value="status">По результату анализа</option>
          </select>
        </div>
        <ErrorBox error={query.error} retry={() => void query.refetch()} />
        <Updated at={query.dataUpdatedAt} />
        {(query.isPlaceholderData || search !== debouncedSearch) && (
          <p className="note" role="status">
            Обновляем выборку. Пока показаны предыдущие результаты.
          </p>
        )}
        {query.isPending ? (
          <p className="loading">Загрузка животных…</p>
        ) : query.isError && !query.data ? null : !query.data?.items.length ? (
          <Empty description="Измените поиск или результат анализа в фильтрах выше.">
            Животные не найдены
          </Empty>
        ) : (
          <div
            className="table-scroll"
            tabIndex={0}
            role="region"
            aria-label="Показатели животных; доступна горизонтальная прокрутка"
          >
            <table>
              <caption className="sr-only">
                Последние показания животных
              </caption>
              <thead>
                {table.getHeaderGroups().map((g) => (
                  <tr key={g.id}>
                    {g.headers.map((h) => (
                      <th
                        scope="col"
                        className={h.index >= 2 ? "numeric" : undefined}
                        key={h.id}
                      >
                        {flexRender(h.column.columnDef.header, h.getContext())}
                      </th>
                    ))}
                  </tr>
                ))}
              </thead>
              <tbody>
                {table.getRowModel().rows.map((row) => (
                  <tr key={row.id}>
                    {row.getVisibleCells().map((c) => (
                      <td
                        className={
                          !["id", "status"].includes(c.column.id)
                            ? "numeric"
                            : undefined
                        }
                        key={c.id}
                      >
                        {flexRender(c.column.columnDef.cell, c.getContext())}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager
          page={page}
          total={query.data?.total || 0}
          onChange={(p) => update("page", String(p))}
        />
      </section>
    </>
  );
}
export function History({ cow, farm }: { cow?: string; farm?: string }) {
  const [metric, setMetric] = useState("body_temperature_c");
  const [hours, setHours] = useState(1);
  const [anchor] = useState(() => Date.now());
  const metrics = useQuery({
    queryKey: ["metrics"],
    queryFn: () => api<Metric[]>("/metrics"),
  });
  const q = useQuery<Point[]>({
    queryKey: ["history", cow, farm, metric, hours, anchor],
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[3] === metric ? previous : undefined,
    queryFn: ({ signal }) => {
      const now = Date.now();
      return api<Point[]>(
        "/telemetry/history?" +
          new URLSearchParams({
            cow_id: cow || "",
            farm_id: farm || "",
            metric_type: metric,
            from: new Date(now - hours * 3600000).toISOString(),
            to: new Date(now).toISOString(),
          }),
        "GET",
        undefined,
        undefined,
        signal,
      );
    },
  });
  const metricLabel =
    metric === "milk_yield_l" ? "Надой" : metricNames[metric] || metric;
  const chartTitle =
    metric === "milk_yield_l"
      ? `Суммарный надой${cow ? " животного" : " по стаду"} за интервал`
      : `Среднее за интервал: ${metricLabel.toLowerCase()}${cow ? " животного" : " по стаду"}`;
  return (
    <>
      <p className="muted">Время в часовом поясе устройства.</p>
      {metric === "feed_intake_kg_1h" && (
        <p className="muted">
          Каждое показание отражает потребление корма за предыдущий час.
          Частота показаний задаётся в настройках симуляции.
        </p>
      )}
      <div className="toolbar">
        <select
          aria-label="Метрика"
          value={metric}
          onChange={(e) => setMetric(e.target.value)}
        >
          {metrics.data?.map((m) => (
            <option key={m.code} value={m.code}>
              {m.name}
            </option>
          ))}
          <option value="milk_yield_l">Надой по ручным записям</option>
          {null}
        </select>
        <select
          aria-label="Период"
          value={hours}
          onChange={(e) => setHours(Number(e.target.value))}
        >
          <option value={0.25}>Последние 15 минут</option>
          <option value={1}>Последний час</option>
          <option value={24}>Сутки</option>
          <option value={168}>Неделя</option>
          <option value={720}>Месяц (30 дней)</option>
        </select>
      </div>
      <ErrorBox error={q.error} retry={() => void q.refetch()} />
      {q.isPlaceholderData && (
        <p className="note" role="status">
          Показан предыдущий период. Загружаем выбранный…
        </p>
      )}
      <ErrorBox error={metrics.error} retry={() => void metrics.refetch()} />
      {q.isPending ? (
        <Loading>Загрузка истории…</Loading>
      ) : q.isError && !q.data ? null : q.data?.some(
          (p) => p.value !== null,
        ) ? (
        <Chart
          title={chartTitle}
          points={q.data}
          unit={
            metric === "milk_yield_l"
              ? "л"
              : metrics.data?.find((m) => m.code === metric)?.unit || ""
          }
        />
      ) : (
        <Empty description="Выберите другой период или дождитесь новых показаний симулятора.">
          Нет показаний за выбранный период
        </Empty>
      )}
    </>
  );
}
export function CowDetail() {
  const { id } = useParams();
  const location = useLocation();
  const returnTo =
    typeof location.state?.from === "string" &&
    location.state.from.startsWith("/monitor")
      ? location.state.from
      : "/monitor";
  const [form, setForm] = useState(false);
  const [recordPage, setRecordPage] = useState(1);
  const q = useQuery({
    queryKey: ["cow", id],
    queryFn: () => api<Cow>("/cows/" + id),
  });
  const records = useQuery({
    queryKey: ["records", id, recordPage],
    queryFn: () =>
      api<Page<TimelineEntry>>(
        "/cows/" + id + "/health-summary?page=" + recordPage,
      ),
  });
  return (
    <>
      <Link className="back-link" to={returnTo} state={{ restore: true }}>
        Вернуться к монитору
      </Link>
      <ErrorBox error={q.error} retry={() => void q.refetch()} />
      {q.isPending && <Loading>Загрузка карточки…</Loading>}
      {q.data && (
        <>
          <div className="page-heading">
            <div>
              <span className="eyebrow">
                КАРТОЧКА ЖИВОТНОГО · {farmName(q.data.farm_id)}
              </span>
              <h1>
                {q.data.id} <span className="light-title">{q.data.name}</span>
              </h1>
              <p>
                Синтетическая телеметрия · последнее окно анализа:{" "}
                {time(q.data.analysis_at)}
              </p>
              {q.data.removed_at && (
                <p>Выбыло из стада {time(q.data.removed_at)}</p>
              )}
            </div>
            <Badge status={q.data.status} />
          </div>
          {q.data.analysis_delayed && (
            <div className="note">
              Анализ задерживается. Показан последний завершённый результат.
            </div>
          )}
          <div className="metric-sections">
            {[
              [
                "Основные показатели",
                [
                  "body_temperature_c",
                  "heart_rate_bpm",
                  "respiratory_rate_bpm",
                ],
              ],
              ["Активность", ["activity_index", "steps_per_min"]],
              [
                "Питание и пищеварение",
                [
                  "rumen_ph",
                  "rumination_min_1h",
                  "feed_intake_kg_1h",
                  "water_intake_l_1h",
                ],
              ],
            ].map(([group, keys]) => (
              <section key={String(group)} className="metric-section">
                <h2>{group}</h2>
                <div className="metric-grid">
                  {(keys as string[]).map((key) => {
                    const label = metricNames[key];
                    const m = q.data!.latest[key];
                    return (
                      <article className="panel metric-card" key={key}>
                        <span>{label}</span>
                        <strong>
                          {m ? number(m.value) : "—"} <small>{m?.unit}</small>
                        </strong>
                        <small className={m?.stale ? "stale" : "muted"}>
                          {m
                            ? m.stale
                              ? "Показание устарело"
                              : "Последнее показание"
                            : "Нет показаний"}
                        </small>
                        <small>{time(m?.recorded_at)}</small>
                      </article>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
          <section className="panel">
            <h2>История показателей</h2>
            <History cow={id} />
          </section>
          <section className="panel">
            <div className="section-heading">
              <h2>Журнал наблюдений</h2>
              <button
                aria-expanded={form}
                aria-controls="cow-manual-form"
                onClick={() => setForm(!form)}
              >
                {form ? "Свернуть форму" : "Добавить запись"}
              </button>
            </div>
            {form && (
              <div id="cow-manual-form">
                <ManualForm
                  cow={id}
                  onSaved={() => {
                    setForm(false);
                    void records.refetch();
                  }}
                />
              </div>
            )}
            <ErrorBox
              error={records.error}
              retry={() => void records.refetch()}
            />
            {records.isPending && <Loading>Загрузка журнала…</Loading>}
            {records.data?.items.length ? (
              records.data.items.map((rec) =>
                rec.entry_type === "manual" ? (
                  <RecordCard key={rec.data.id} record={rec.data} />
                ) : (
                  <details
                    className={"record timeline-" + rec.entry_type}
                    key={rec.data.id}
                  >
                    <summary>
                      {rec.entry_type === "prediction"
                        ? "Анализ показателей"
                        : "Уведомление"}{" "}
                      · {time(rec.event_at)}{" "}
                      <Badge
                        status={
                          rec.entry_type === "prediction"
                            ? rec.data.status
                            : rec.data.state
                        }
                      />
                    </summary>
                    <div className="section-heading">
                      <strong>
                        {rec.entry_type === "prediction"
                          ? "Результат анализа"
                          : "Уведомление"}{" "}
                        · {time(rec.event_at)}
                      </strong>
                      <Badge
                        status={
                          rec.entry_type === "prediction"
                            ? rec.data.status
                            : rec.data.state
                        }
                      />
                    </div>
                    {rec.entry_type === "prediction" ? (
                      <p>
                        Модель: {rec.data.model_version}. Оценка аномальности:{" "}
                        {rec.data.anomaly_score == null
                          ? "нет"
                          : number(rec.data.anomaly_score, 3)}
                        .
                      </p>
                    ) : (
                      <Link to="/alerts">Открыть уведомления</Link>
                    )}
                  </details>
                ),
              )
            ) : records.isSuccess ? (
              <Empty description="Добавьте осмотр, доение или другое наблюдение.">
                Наблюдений пока нет
              </Empty>
            ) : null}
            <Pager
              page={recordPage}
              total={records.data?.total || 0}
              onChange={setRecordPage}
            />
          </section>
        </>
      )}
    </>
  );
}
function RecordCard({ record }: { record: RecordEntry }) {
  const [edit, setEdit] = useState(false);
  const [history, setHistory] = useState(false);
  const q = useQuery({
    queryKey: ["revisions", record.id],
    queryFn: () =>
      api<Record<string, unknown>[]>(
        "/" + record.kind + "/" + record.id + "/revisions",
      ),
    enabled: history,
  });
  return (
    <details className="record timeline-manual">
      <summary>
        <strong>
          {kinds[record.kind] || record.kind} · {time(record.observed_at)}
        </strong>
      </summary>
      <p className="muted">Версия {record.version}</p>
      <dl>
        {Object.entries(record.payload).map(([k, v]) => (
          <div key={k}>
            <dt>{fieldLabels[k] || k}</dt>
            <dd>
              {k === "test"
                ? labTests[String(v)]?.name || String(v)
                : k === "unit"
                  ? (
                      {
                        "mmol/L": "ммоль/л",
                        "cells/mL": "клеток/мл",
                      } as Record<string, string>
                    )[String(v)] || String(v)
                  : typeof v === "number"
                    ? number(v)
                    : String(v)}
            </dd>
          </div>
        ))}
      </dl>
      <small>
        Создано {time(record.created_at)} · автор{" "}
        {record.created_by_name || record.created_by}
      </small>
      <div className="actions">
        <button
          aria-expanded={edit}
          aria-controls={"edit-" + record.id}
          onClick={() => setEdit(!edit)}
        >
          Исправить
        </button>
        <button
          aria-expanded={history}
          aria-controls={"revisions-" + record.id}
          onClick={() => setHistory(!history)}
        >
          История исправлений
        </button>
      </div>
      {edit && (
        <div id={"edit-" + record.id}>
          <ManualForm
            cow={record.cow_id}
            record={record}
            onSaved={() => setEdit(false)}
          />
        </div>
      )}
      <ErrorBox error={q.error} retry={() => void q.refetch()} />
      <div id={"revisions-" + record.id}>
        {history && q.isPending && <Loading />}
        {history &&
          q.data?.map((v, i) => (
            <div className="revision" key={i}>
              Версия {String(v.version)} · {String(v.reason)} ·{" "}
              {time(String(v.created_at))}
              <dl>
                {Object.entries(
                  (v.payload || {}) as Record<string, unknown>,
                ).map(([key, value]) => (
                  <div key={key}>
                    <dt>{fieldLabels[key] || key}</dt>
                    <dd>{String(value)}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
      </div>
    </details>
  );
}
