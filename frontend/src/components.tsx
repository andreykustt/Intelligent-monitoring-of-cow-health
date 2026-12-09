import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { statusNames, type AlertRankingEntry, type Point } from "./api";
const LazyChart = lazy(() => import("./chart"));
const LazyAlertRankingChart = lazy(() =>
  import("./chart").then(({ AlertRankingChart }) => ({ default: AlertRankingChart })),
);
export function Icon({ name, size = 20 }: { name: string; size?: number }) {
  const paths: Record<string, React.ReactNode> = {
    overview: (
      <>
        <rect x="3" y="3" width="7" height="7" rx="1" />
        <rect x="14" y="3" width="7" height="7" rx="1" />
        <rect x="3" y="14" width="7" height="7" rx="1" />
        <rect x="14" y="14" width="7" height="7" rx="1" />
      </>
    ),
    monitor: (
      <>
        <rect x="3" y="4" width="18" height="13" rx="2" />
        <path d="M8 21h8M12 17v4M5 11h3l2-4 4 7 2-3h3" />
      </>
    ),
    records: (
      <>
        <path d="M9 4H5v17h14V4h-4M8 10h8M8 14h8M8 18h5" />
        <rect x="9" y="2" width="6" height="4" rx="1" />
      </>
    ),
    alerts: (
      <>
        <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" />
      </>
    ),
    simulations: (
      <>
        <path d="m8 4 12 8-12 8Z" />
      </>
    ),
    animals: (
      <>
        <path d="m3 8 4-4h10l4 4-3 4v7H6v-7ZM7 4v5M17 4v5M9 15h.01M15 15h.01M10 19v2h4v-2" />
      </>
    ),
    users: (
      <>
        <circle cx="9" cy="7" r="4" />
        <path d="M2 21v-3a7 7 0 0 1 14 0v3M17 4a4 4 0 0 1 0 8M19 15a6 6 0 0 1 3 6" />
      </>
    ),
    menu: <path d="M3 6h18M3 12h18M3 18h18" />,
    close: <path d="m6 6 12 12M6 18 18 6" />,
    empty: (
      <>
        <path d="M4 4h16v16H4ZM4 13h5l2 3h2l2-3h5" />
      </>
    ),
    eye: (
      <>
        <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z" />
        <circle cx="12" cy="12" r="3" />
      </>
    ),
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {paths[name] || paths.records}
    </svg>
  );
}
export function Badge({ status }: { status: string }) {
  return (
    <span className={"badge " + status}>{statusNames[status] || status}</span>
  );
}
export function ErrorBox({
  error,
  retry,
}: {
  error: unknown;
  retry?: () => void;
}) {
  return error ? (
    <div className="error" role="alert">
      <span>{error instanceof Error ? error.message : "Ошибка загрузки"}</span>
      {retry && (
        <button onClick={retry} type="button">
          Повторить загрузку
        </button>
      )}
    </div>
  ) : null;
}
export function Empty({
  children = "Данных пока нет",
  description = "Сохранённые записи появятся здесь.",
}: {
  children?: React.ReactNode;
  description?: string;
}) {
  return (
    <div className="empty">
      <span className="empty-icon">
        <Icon name="empty" size={32} />
      </span>
      <h3>{children}</h3>
      <p>{description}</p>
    </div>
  );
}
export function Pager({
  page,
  total,
  onChange,
}: {
  page: number;
  total: number;
  onChange: (v: number) => void;
}) {
  return (
    <nav className="pager" aria-label="Страницы списка">
      <span>Всего записей: {total}</span>
      <button disabled={page <= 1} onClick={() => onChange(page - 1)}>
        Назад
      </button>
      <span aria-current="page">
        {page} из {Math.max(1, Math.ceil(total / 25))}
      </span>
      <button disabled={page * 25 >= total} onClick={() => onChange(page + 1)}>
        Далее
      </button>
    </nav>
  );
}

export function Loading({
  children = "Загрузка данных…",
}: {
  children?: React.ReactNode;
}) {
  return (
    <p className="loading" role="status">
      {children}
    </p>
  );
}
const snapshotTime = new Intl.DateTimeFormat("ru-RU", {
  year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", timeZoneName: "short",
});
export function Updated({ at }: { at: number }) {
  return (
    <p className="updated">
      {at
        ? <>Снимок данных: <time dateTime={new Date(at).toISOString()}>{snapshotTime.format(at)}</time></>
        : "Снимок данных ещё не получен"}
    </p>
  );
}
export function useDebounced<T>(value: T, delay = 300) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}
export function Chart(props: {
  points: Point[];
  unit: string;
  title?: string;
}) {
  return (
    <Suspense fallback={<Loading>Загрузка графика…</Loading>}>
      <LazyChart {...props} />
    </Suspense>
  );
}

export function AlertRankingChart({ rows }: { rows: AlertRankingEntry[] }) {
  return (
    <Suspense fallback={<Loading>Загрузка графика…</Loading>}>
      <LazyAlertRankingChart rows={rows} />
    </Suspense>
  );
}
// Native constraints remain the source of truth; errors are linked to controls.
export function ValidatedForm({
  children,
  onSubmit,
  onChange,
  ...props
}: ComponentProps<"form">) {
  const prefix = useId();
  const summary = useRef<HTMLDivElement>(null);
  const [errors, setErrors] = useState<
    { id: string; label: string; message: string }[]
  >([]);
  const clearField = (form: HTMLFormElement, id: string) => {
    const control = Array.from(form.elements).find((el) => el.id === id) as
      | HTMLElement
      | undefined;
    control?.removeAttribute("aria-invalid");
    const described = control
      ?.getAttribute("aria-describedby")
      ?.split(" ")
      .filter((v) => v !== id + "-error")
      .join(" ");
    if (described) control?.setAttribute("aria-describedby", described);
    else control?.removeAttribute("aria-describedby");
    form.querySelector(`[data-error-for="${CSS.escape(id)}"]`)?.remove();
  };
  return (
    <form
      {...props}
      noValidate
      onChange={(e) => {
        const target = e.target as HTMLInputElement;
        if (target instanceof HTMLSelectElement && !target.name) {
          errors.forEach((err) => clearField(e.currentTarget, err.id));
          setErrors([]);
        } else if (target.id) {
          clearField(e.currentTarget, target.id);
          setErrors((old) => old.filter((err) => err.id !== target.id));
        }
        onChange?.(e);
      }}
      onSubmit={(e) => {
        errors.forEach((err) => clearField(e.currentTarget, err.id));
        const invalid = Array.from(e.currentTarget.elements).filter(
          (
            el,
          ): el is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement =>
            (el instanceof HTMLInputElement ||
              el instanceof HTMLSelectElement ||
              el instanceof HTMLTextAreaElement) &&
            !el.validity.valid,
        );
        const found = invalid.map((el) => {
          if (!el.id)
            el.id = `${prefix}-field-${Array.from(e.currentTarget.elements).indexOf(el)}`;
          const label =
            el.getAttribute("aria-label") ||
            el.labels?.[0]?.textContent?.trim() ||
            el.name;
          const message = el.validity.customError
            ? el.validationMessage
            : el.validity.valueMissing
              ? "Заполните это поле."
              : el.validity.rangeUnderflow
                ? `Минимум: ${el.getAttribute("min")}.`
                : el.validity.rangeOverflow
                  ? `Максимум: ${el.getAttribute("max")}.`
                  : el.validity.tooShort
                    ? "Значение слишком короткое."
                    : el.validity.stepMismatch
                      ? "Проверьте допустимый шаг значения."
                      : "Проверьте формат значения.";
          el.setAttribute("aria-invalid", "true");
          el.setAttribute(
            "aria-describedby",
            `${el.getAttribute("aria-describedby") || ""} ${el.id}-error`.trim(),
          );
          const inline = document.createElement("span");
          inline.id = el.id + "-error";
          inline.className = "field-error";
          inline.dataset.errorFor = el.id;
          inline.textContent = message;
          el.insertAdjacentElement("afterend", inline);
          return { id: el.id, label, message };
        });
        setErrors(found);
        if (found.length) {
          e.preventDefault();
          requestAnimationFrame(() => summary.current?.focus());
          return;
        }
        onSubmit?.(e);
      }}
    >
      {errors.length > 0 && (
        <div
          className="error error-summary"
          tabIndex={-1}
          ref={summary}
          role="alert"
        >
          <strong>Проверьте поля формы</strong>
          <ul>
            {errors.map((err) => (
              <li key={err.id}>
                <a
                  href={`#${err.id}`}
                  onClick={(e) => {
                    e.preventDefault();
                    const control = document.getElementById(err.id);
                    let ancestor = control?.parentElement;
                    while (ancestor) {
                      if (ancestor instanceof HTMLDetailsElement)
                        ancestor.open = true;
                      ancestor = ancestor.parentElement;
                    }
                    control?.focus();
                  }}
                >
                  {err.label}: {err.message}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
      {children}
    </form>
  );
}
