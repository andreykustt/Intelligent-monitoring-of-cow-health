import { useEffect, useRef } from "react";
import { Link, useNavigate } from "react-router-dom";
import * as echarts from "echarts/core";
import { BarChart, LineChart } from "echarts/charts";
import { GridComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import { number, type AlertRankingEntry, type Point } from "./api";
echarts.use([BarChart, LineChart, GridComponent, TooltipComponent, CanvasRenderer]);

function useChart() {
  const ref = useRef<HTMLDivElement>(null);
  const instance = useRef<echarts.EChartsType | null>(null);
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
  return { ref, instance };
}

function axisRange(values: number[]) {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max((max - min) * 1.1, Math.abs(min) * 0.01, 0.001);
  const magnitude = 10 ** Math.floor(Math.log10(span / 4));
  const interval = ([1, 2, 2.5, 5, 10].find((step) => step * magnitude >= span / 4) ?? 10) * magnitude;
  const center = (min + max) / 2;
  const decimals = Math.max(0, -Math.floor(Math.log10(interval)) + 1);
  return {
    min: Number((Math.floor((center - span / 2) / interval) * interval).toFixed(decimals)),
    max: Number((Math.ceil((center + span / 2) / interval) * interval).toFixed(decimals)),
    interval,
  };
}

export default function Chart({
  points,
  unit,
  title = "История показателя",
}: {
  points: Point[];
  unit: string;
  title?: string;
}) {
  const { ref, instance } = useChart();
  useEffect(() => {
    const first = points.findIndex((point) => point.value !== null);
    if (first < 0) return;
    let last = points.length - 1;
    while (points[last].value === null) last--;
    const visible = points.slice(first, last + 1);
    const values = visible.flatMap(({ value }) => value === null ? [] : [value]);
    const sameDay =
      new Date(points[first].recorded_at).toDateString() ===
      new Date(points[last].recorded_at).toDateString();
    instance.current?.setOption({
      animation: false,
      color: ["#24684f"],
      grid: { left: 68, right: 16, top: 32, bottom: 48 },
      tooltip: {
        trigger: "axis",
        confine: true,
        valueFormatter: (value: number) =>
          value == null ? "Нет данных" : `${number(value, 4)} ${unit}`,
      },
      xAxis: {
        type: "time",
        axisLabel: {
          hideOverlap: true,
          color: "#526359",
          formatter: (value: number) =>
            new Date(value).toLocaleString("ru-RU", {
              ...(!sameDay && { day: "2-digit", month: "2-digit" }),
              hour: "2-digit",
              minute: "2-digit",
            }),
        },
      },
      yAxis: {
        type: "value",
        scale: true,
        name: unit,
        ...axisRange(values),
        axisLabel: { color: "#526359", formatter: (v: number) => number(v, 4) },
        splitLine: { lineStyle: { color: "#e0e7e2" } },
      },
      series: [
        {
          type: "line",
          smooth: false,
          symbol: "circle",
          symbolSize: (_: unknown, { dataIndex }: { dataIndex: number }) =>
            visible[dataIndex - 1]?.value == null &&
            visible[dataIndex + 1]?.value == null ? 5 : 0,
          connectNulls: false,
          data: visible.map((p) => [p.recorded_at, p.value]),
        },
      ],
    });
  }, [instance, points, unit]);
  const gaps = points.some((p) => p.value === null);
  return (
    <figure className="chart-figure">
      <figcaption>
        {title} · {unit || "безразмерный показатель"}
      </figcaption>
      <div
        ref={ref}
        className="chart"
        role="img"
        aria-label={title}
      />
      <p className="muted">
        Наблюдений:{" "}
        {number(
          points.reduce((sum, p) => sum + (p.count || 0), 0),
          0,
        )}
        .{gaps && " График охватывает период от первого до последнего показания. Пропуски внутри периода видны как разрывы."}
      </p>
    </figure>
  );
}

function cowPath(id: string) {
  return "/cows/" + encodeURIComponent(id);
}

export function AlertRankingChart({ rows }: { rows: AlertRankingEntry[] }) {
  const { ref, instance } = useChart();
  const navigate = useNavigate();
  const axisHeight = 28;
  useEffect(() => {
    const chart = instance.current;
    if (!chart) return;
    chart.setOption({
      animation: false,
      color: ["#24684f"],
      grid: { left: 4, right: 48, top: 0, bottom: axisHeight },
      xAxis: { type: "value", minInterval: 1 },
      yAxis: {
        type: "category",
        inverse: true,
        show: false,
        data: rows.map((row) => row.cow_id),
      },
      series: [{
        type: "bar",
        barMaxWidth: 22,
        label: { show: true, position: "right", color: "#35483d" },
        data: rows.map((row) => row.count),
      }],
    });
    const openCow = (event: { dataIndex: number }) => {
      const row = rows[event.dataIndex];
      if (row) void navigate(cowPath(row.cow_id));
    };
    chart.on("click", "series.bar", openCow);
    return () => {
      chart.off("click", openCow);
    };
  }, [instance, navigate, rows]);

  return (
    <figure className="chart-figure alert-ranking-plot">
      <ol className="alert-ranking-labels" style={{ paddingBottom: axisHeight }}>
        {rows.map(({ cow_id, name, count }) => (
          <li key={cow_id}>
            <Link
              to={cowPath(cow_id)}
              title={`${cow_id} · ${name}`}
              aria-label={`${cow_id} · ${name}, предупреждений: ${count}`}
            >
              {cow_id} · {name}
            </Link>
          </li>
        ))}
      </ol>
      <div
        ref={ref}
        className="alert-ranking-bars"
        style={{ height: rows.length * 36 + axisHeight }}
        aria-hidden="true"
      />
    </figure>
  );
}
