import { useEffect, useState, type RefObject } from "react";
import { metricNames, number, time } from "./api";

export type LiveReading = {
  event_id: string;
  simulation_id: string;
  cow_id: string;
  metric_type: string;
  value: number;
  recorded_at: string;
  source: "synthetic" | "replay";
};

const units: Record<string, string> = {
  body_temperature_c: "°C",
  heart_rate_bpm: "уд/мин",
  respiratory_rate_bpm: "вдохов/мин",
  steps_per_min: "шаг/мин",
  rumination_min_1h: "мин/ч",
  feed_intake_kg_1h: "кг/ч",
  water_intake_l_1h: "л/ч",
};

export function SimulationLog({ farm, readings, connected }: {
  farm: string;
  readings: RefObject<{ farm: string; rows: LiveReading[] }>;
  connected: boolean;
}) {
  const [rows, setRows] = useState<LiveReading[]>([]);
  const [frozen, setFrozen] = useState(false);
  useEffect(() => {
    if (frozen) return;
    const refresh = () => {
      if (readings.current.farm === farm) setRows(readings.current.rows);
    };
    refresh();
    const timer = window.setInterval(refresh, 1000);
    return () => window.clearInterval(timer);
  }, [farm, readings, frozen]);

  return (
    <section className="panel" aria-labelledby="simulation-log-title">
      <div className="section-heading">
        <h2 id="simulation-log-title">Живой журнал измерений</h2>
        <button type="button" onClick={() => setFrozen(!frozen)}>
          {frozen ? "Возобновить обновление" : "Приостановить обновление"}
        </button>
      </div>
      <p>До 100 последних сохранённых измерений, полученных в этой вкладке. Пауза журнала не останавливает симуляцию.</p>
      <p role="status">{connected ? (frozen ? "Обновление на паузе" : "Подключено") : "Переподключение. Во время разрыва возможны пропуски."}</p>
      {rows.length ? (
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Таблица живых измерений" style={{ maxHeight: "24rem" }}>
          <table>
            <thead><tr><th>Время измерения</th><th>Животное</th><th>Метрика</th><th>Значение</th><th>Источник</th><th>Запуск</th></tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.event_id}>
                  <td>{time(row.recorded_at)}</td>
                  <td>{row.cow_id}</td>
                  <td>{metricNames[row.metric_type] ?? row.metric_type}</td>
                  <td>{number(row.value, 4)} {units[row.metric_type]}</td>
                  <td>{row.source === "replay" ? "Повтор истории" : "Генерация"}</td>
                  <td><code title={row.simulation_id}>{row.simulation_id.slice(0, 8)}</code></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p>Пока нет полученных измерений. Запустите симуляцию, чтобы увидеть поток.</p>}
    </section>
  );
}
