import { useEffect, useRef, useState } from "react";
import * as echarts from "echarts/core";
import { LineChart } from "echarts/charts";
import { GridComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import { number, time, type Point } from "./api";
echarts.use([LineChart, GridComponent, TooltipComponent, CanvasRenderer]);
export default function Chart({
  points,
  unit,
  title = "История показателя",
}: {
  points: Point[];
  unit: string;
  title?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const instance = useRef<echarts.EChartsType | null>(null);
  const [page, setPage] = useState(1);
  useEffect(() => {
    if (!ref.current) return;
    const chart = echarts.init(ref.current);
    instance.current = chart;
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(ref.current);
    return () => {
      observer.disconnect();
      chart.dispose();
      instance.current = null;
    };
  }, []);
  useEffect(() => {
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    instance.current?.setOption({
      animation: !reduced,
      animationDurationUpdate: 200,
      color: ["#24684f"],
      grid: { left: 52, right: 16, top: 32, bottom: 48 },
      tooltip: {
        trigger: "axis",
        confine: true,
        valueFormatter: (value: number) =>
          value == null ? "Нет данных" : `${number(value)} ${unit}`,
      },
      xAxis: {
        type: "time",
        axisLabel: {
          hideOverlap: true,
          color: "#526359",
          formatter: (value: number) =>
            new Date(value).toLocaleString("ru-RU", {
              day: "2-digit",
              month: "2-digit",
              hour: "2-digit",
              minute: "2-digit",
            }),
        },
      },
      yAxis: {
        type: "value",
        scale: true,
        name: unit,
        axisLabel: { color: "#526359", formatter: (v: number) => number(v) },
        splitLine: { lineStyle: { color: "#e0e7e2" } },
      },
      series: [
        {
          type: "line",
          smooth: false,
          showSymbol: false,
          connectNulls: false,
          areaStyle: { opacity: 0.06 },
          data: points.map((p) => [p.recorded_at, p.value]),
        },
      ],
    });
  }, [points, unit]);
  const current = Math.min(page, Math.max(1, Math.ceil(points.length / 25)));
  return (
    <figure className="chart-figure">
      <figcaption>
        {title} · {unit || "безразмерный показатель"}
      </figcaption>
      <div
        ref={ref}
        className="chart"
        role="img"
        aria-label={`${title}. Таблица значений доступна ниже.`}
      />
      <p className="muted">
        Наблюдений:{" "}
        {number(
          points.reduce((sum, p) => sum + (p.count || 0), 0),
          0,
        )}
        . Интервалов без данных: {points.filter((p) => p.value === null).length}
        . Пропуски показаны разрывами линии.
      </p>
      <details>
        <summary>Таблица значений графика</summary>
        <div
          className="table-scroll"
          tabIndex={0}
          role="region"
          aria-label="Значения графика"
        >
          <table>
            <caption className="sr-only">{title}</caption>
            <thead>
              <tr>
                <th scope="col">Начало интервала</th>
                <th scope="col">Значение, {unit}</th>
                <th scope="col">Наблюдений</th>
              </tr>
            </thead>
            <tbody>
              {points.slice((current - 1) * 25, current * 25).map((p) => (
                <tr key={p.recorded_at}>
                  <th scope="row">{time(p.recorded_at)}</th>
                  <td className="numeric">
                    {p.value === null ? "Нет данных" : number(p.value)}
                  </td>
                  <td className="numeric">{number(p.count || 0, 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <nav className="pager" aria-label="Страницы значений графика">
          <span>Интервалов: {points.length}</span>
          <button disabled={current <= 1} onClick={() => setPage(current - 1)}>
            Назад
          </button>
          <span>
            {current} из {Math.max(1, Math.ceil(points.length / 25))}
          </span>
          <button
            disabled={current * 25 >= points.length}
            onClick={() => setPage(current + 1)}
          >
            Далее
          </button>
        </nav>
      </details>
    </figure>
  );
}
