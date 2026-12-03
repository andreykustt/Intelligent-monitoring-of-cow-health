import { useEffect, useRef } from "react";
import * as echarts from "echarts/core";
import { LineChart } from "echarts/charts";
import { GridComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import { number, type Point } from "./api";
echarts.use([LineChart, GridComponent, TooltipComponent, CanvasRenderer]);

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
  }, [points, unit]);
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
