import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type RecordEntry, type Page, type Cow } from "./api";
import { ErrorBox, ValidatedForm, useDebounced } from "./components";
export const kinds: Record<string, string> = {
  milkings: "Доение",
  inspections: "Визуальный осмотр",
  "laboratory-results": "Лабораторный результат",
  "body-condition-records": "Упитанность и копыта",
  "veterinary-examinations": "Ветеринарный осмотр",
};
type Field = {
  key: string;
  label: string;
  unit?: string;
  options?: string[];
  optional?: boolean;
};
const fields: Record<string, Field[]> = {
  milkings: [
    { key: "yield_l", label: "Объём молока", unit: "л" },
    { key: "flow_l_min", label: "Скорость потока", unit: "л/мин" },
    { key: "temperature_c", label: "Температура молока", unit: "°C" },
    ...["fl", "fr", "rl", "rr"].map((q, i) => ({
      key: "conductivity_" + q,
      label:
        "Проводимость: " +
        ["передняя левая", "передняя правая", "задняя левая", "задняя правая"][
          i
        ],
      unit: "мСм/см",
    })),
    { key: "weight_kg", label: "Масса животного", unit: "кг", optional: true },
  ],
  inspections: [
    {
      key: "appetite",
      label: "Аппетит",
      options: ["обычный", "снижен", "отсутствует"],
    },
    {
      key: "gait",
      label: "Походка",
      options: ["без замечаний", "изменена", "затруднена"],
    },
    {
      key: "condition",
      label: "Общее состояние",
      options: ["без замечаний", "требует внимания", "требует осмотра"],
    },
    { key: "notes", label: "Комментарий", optional: true },
  ],
  "laboratory-results": [
    {
      key: "test",
      label: "Анализ",
      options: ["bhb", "calcium", "scc", "fat", "protein", "lactose"],
    },
    { key: "value", label: "Результат", unit: "в единицах выбранного анализа" },
  ],
  "body-condition-records": [
    { key: "bcs", label: "Упитанность BCS", unit: "шкала 1–5; шаг 0,25" },
    {
      key: "hoof",
      label: "Состояние копыт",
      options: ["без замечаний", "требует внимания", "требует осмотра"],
    },
  ],
  "veterinary-examinations": [
    {
      key: "rectal_temperature_c",
      label: "Ректальная температура",
      unit: "°C",
      optional: true,
    },
    {
      key: "reproductive_status",
      label: "Репродуктивный статус",
      options: ["не указан", "стельная", "не стельная", "после отёла"],
    },
    { key: "notes", label: "Заметки" },
  ],
};
export const labTests: Record<string, { name: string; unit: string }> = {
  bhb: { name: "Бета-гидроксибутират (BHB)", unit: "ммоль/л" },
  calcium: { name: "Кальций", unit: "ммоль/л" },
  scc: { name: "Соматические клетки", unit: "клеток/мл" },
  fat: { name: "Массовая доля жира", unit: "%" },
  protein: { name: "Массовая доля белка", unit: "%" },
  lactose: { name: "Лактоза", unit: "%" },
};
export function ManualPage({ farm }: { farm: string }) {
  const [params] = useSearchParams();
  return (
    <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">НАБЛЮДЕНИЯ</span>
          <h1>Новая ручная запись</h1>
          <p>Сохраните измерение с фактическим временем наблюдения.</p>
        </div>
      </div>
      <section className="panel form-panel">
        <ManualForm cow={params.get("cow_id") || undefined} farm={farm} />
      </section>
    </>
  );
}
export function ManualForm({
  cow,
  farm,
  record,
  onSaved,
}: {
  cow?: string;
  farm?: string;
  record?: RecordEntry;
  onSaved?: () => void;
}) {
  const [labTest, setLabTest] = useState(String(record?.payload.test || "bhb"));
  const [cowSearch, setCowSearch] = useState(cow || "");
  const debouncedCow = useDebounced(cowSearch);
  const candidates = useQuery({
    queryKey: ["cow-options", farm, debouncedCow],
    enabled: !cow,
    queryFn: ({ signal }) =>
      api<Page<Cow>>(
        "/cows?" +
          new URLSearchParams({ farm_id: farm || "", q: debouncedCow }),
        "GET",
        undefined,
        undefined,
        signal,
      ),
  });
  const [kind, setKind] = useState(record?.kind || "milkings");
  const [error, setError] = useState<unknown>();
  const [success, setSuccess] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const key = useRef(crypto.randomUUID());
  const client = useQueryClient();
  useEffect(() => {
    const fn = (e: BeforeUnloadEvent) => {
      if (dirty) {
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", fn);
    return () => window.removeEventListener("beforeunload", fn);
  }, [dirty]);
  const date = new Date(record?.observed_at || Date.now());
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
  function renderField(field: Field) {
    const unit =
      kind === "laboratory-results" && field.key === "value"
        ? labTests[labTest].unit
        : field.unit;
    return (
      <label
        key={field.key}
        className={field.key === "notes" ? "full-width" : undefined}
      >
        <span className="field-title">
          {field.label}
          {unit && <small> · {unit}</small>}
          {field.optional && <small> · необязательно</small>}
        </span>
        {field.options ? (
          <select
            aria-label={field.label}
            name={field.key}
            defaultValue={String(
              record?.payload[field.key] || field.options[0],
            )}
            onChange={
              field.key === "test"
                ? (e) => setLabTest(e.target.value)
                : undefined
            }
          >
            {field.options.map((option) => (
              <option key={option} value={option}>
                {field.key === "test" ? labTests[option].name : option}
              </option>
            ))}
          </select>
        ) : field.key === "notes" ? (
          <textarea
            aria-label={field.label}
            name={field.key}
            defaultValue={String(record?.payload[field.key] || "")}
            required={!field.optional}
            maxLength={4000}
          />
        ) : (
          <input
            aria-label={field.label}
            name={field.key}
            type={field.unit ? "number" : "text"}
            min={field.key === "bcs" ? 1 : 0}
            max={field.key === "bcs" ? 5 : undefined}
            step={field.key === "bcs" ? 0.25 : "any"}
            defaultValue={String(record?.payload[field.key] ?? "")}
            required={!field.optional}
          />
        )}
      </label>
    );
  }
  return (
    <ValidatedForm
      className="manual-form"
      onChange={() => {
        setDirty(true);
        setSuccess(false);
      }}
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(undefined);
        const f = new FormData(e.currentTarget);
        const payload: Record<string, unknown> = {};
        for (const field of fields[kind]) {
          const raw = String(f.get(field.key) || "");
          if (raw !== "") payload[field.key] = field.unit ? Number(raw) : raw;
        }
        if (kind === "laboratory-results") {
          payload.unit = (
            {
              bhb: "mmol/L",
              calcium: "mmol/L",
              scc: "cells/mL",
              fat: "%",
              protein: "%",
              lactose: "%",
            } as Record<string, string>
          )[String(payload.test)];
        }
        try {
          await api(
            "/" + kind + (record ? "/" + record.id : ""),
            record ? "PATCH" : "POST",
            {
              cow_id: String(f.get("cow_id")),
              observed_at: new Date(String(f.get("observed_at"))).toISOString(),
              payload,
              ...(record
                ? { version: record.version, reason: String(f.get("reason")) }
                : {}),
            },
            key.current,
          );
          setDirty(false);
          setSuccess(true);
          key.current = crypto.randomUUID();
          await client.invalidateQueries({
            predicate: (query) =>
              ["records", "cow", "history", "overview"].includes(
                String(query.queryKey[0]),
              ),
          });
          onSaved?.();
        } catch (err) {
          setError(err);
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="form-grid">
        <label>
          Тип записи
          <select
            value={kind}
            disabled={!!record}
            onChange={(e) => setKind(e.target.value)}
          >
            {Object.entries(kinds).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Животное
          <input
            name="cow_id"
            list="manual-cow-options"
            value={cowSearch}
            onChange={(e) => setCowSearch(e.target.value)}
            readOnly={!!cow}
            required
            placeholder="Начните вводить номер"
          />
        </label>
        {!cow && (
          <datalist id="manual-cow-options">
            {candidates.data?.items.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </datalist>
        )}
        <label>
          Время измерения
          <input
            type="datetime-local"
            name="observed_at"
            defaultValue={local}
            max={new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
              .toISOString()
              .slice(0, 16)}
            required
          />
        </label>
      </div>
      <fieldset key={kind}>
        <legend>{kinds[kind]}</legend>
        <div className="form-grid two-columns">
          {fields[kind]
            .filter((field) => !field.key.startsWith("conductivity_"))
            .map((field) => renderField(field))}
        </div>
        {kind === "milkings" && (
          <fieldset className="conductivity-group">
            <legend>Проводимость по четвертям вымени</legend>
            <p>мСм/см · передние четверти сверху, задние снизу</p>
            <div className="form-grid two-columns">
              {fields[kind]
                .filter((field) => field.key.startsWith("conductivity_"))
                .map((field) => renderField(field))}
            </div>
          </fieldset>
        )}
      </fieldset>
      {record && (
        <label>
          Причина исправления
          <textarea name="reason" required maxLength={4000} />
        </label>
      )}
      <p className="note">
        Автор определяется вашей учётной записью. Исправления сохраняются в
        истории.
      </p>
      {!cow && (
        <ErrorBox
          error={candidates.error}
          retry={() => void candidates.refetch()}
        />
      )}
      <ErrorBox error={error} />
      {success && (
        <div className="success" role="status">
          Запись сохранена
        </div>
      )}
      <button className="primary" disabled={busy}>
        {busy
          ? "Сохранение…"
          : record
            ? "Сохранить исправление"
            : "Сохранить запись"}
      </button>
    </ValidatedForm>
  );
}

export const fieldLabels: Record<string, string> = {
  cow_id: "Животное",
  observed_at: "Время наблюдения",
  yield_l: "Объём молока, л",
  flow_l_min: "Скорость, л/мин",
  temperature_c: "Температура, °C",
  conductivity_fl: "Проводимость ПЛ, мСм/см",
  conductivity_fr: "Проводимость ПП, мСм/см",
  conductivity_rl: "Проводимость ЗЛ, мСм/см",
  conductivity_rr: "Проводимость ЗП, мСм/см",
  weight_kg: "Масса, кг",
  appetite: "Аппетит",
  gait: "Походка",
  condition: "Общее состояние",
  notes: "Заметки",
  test: "Анализ",
  value: "Результат",
  unit: "Единица",
  bcs: "Упитанность BCS (1–5)",
  hoof: "Состояние копыт",
  rectal_temperature_c: "Ректальная температура, °C",
  reproductive_status: "Репродуктивный статус",
};
