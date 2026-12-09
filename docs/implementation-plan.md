# Implementation roadmap (one milestone per agent session)

| Milestone | Deliverable | Exit check |
|---|---|---|
| M0 | Confirm contracts, metrics, two roles and product boundaries | docs aligned; no ambiguous units |
| M1 | Repo + Compose + Postgres migrations + RabbitMQ + Nginx + React/Go skeleton | stack starts; readiness checks; API returns auth identity |
| M2 | Simulator + ingest + RabbitMQ + worker + storage | 200 cows generate; readings saved idempotently |
| M3 | REST snapshots/history + WebSocket + React monitor | live table updates; filter/sort server-side; reconnect resync |
| M4 | Manual forms, audit, cow profile | milking/lab/inspection saved and visible in timeline |
| M5 | ML offline training + API + analyzer + alerts | anomalous pattern generates alert; ML outage doesn't stop ingest |
| M6 | Analytics, RBAC, simulation admin console | correct role gating, charts with server aggregation |
| M7 | Integration, load tests, user documentation, demo | acceptance scenarios pass and limits documented |

## Актуальные доработки MVP

- [x] **Показать коров с наибольшим числом предупреждений — аналитика.** На обзоре стада добавить горизонтальный график с рейтингом коров за последние 24 часа, 7 и 30 дней. Считать на сервере уникальные уведомления по времени их создания, включая закрытые. Повторные обновления того же уведомления не увеличивают счётчик. Для каждой коровы показать число предупреждений и переход в карточку. Проверить границы периода, пустой результат и изоляцию данных по фермам.
- [ ] **Откалибровать синтетический генератор — симулятор и ML.** Для каждой метрики настроить базовый диапазон, различия между животными, суточные колебания и величину естественного шума. Добавить случайные эпизоды с плавным началом и восстановлением, ограниченной интенсивностью и длительностью, а также согласованным изменением связанных метрик. Зафиксировать настройки и воспроизводимость по seed. Проверить распределения, скорость изменения и частоту эпизодов на нескольких прогонах, затем использовать откалиброванные ряды при переоценке ML.

## Тестирование и приёмка M7

- [ ] **Повысить качество определения аномалий — ML и тестирование.** Воспроизвести случай из аудита: 200 из 200 коров имеют статус «Аномалия», открыто 200 уведомлений. Зафиксировать конфигурацию симуляции, версию модели и признаки по окнам. Сверить выход анализатора, сохранённые прогнозы и счётчики обзора. Расширить синтетическую выборку по животным, частотам измерений, пропускам и типам отклонений. Сравнить новую модель с текущей на одном отложенном наборе с разделением по животным и времени. Тестирование независимо подтверждает, что доля ложных тревог снизилась, число обнаруженных эпизодов сохранилось или выросло, а неполные окна дают «Недостаточно данных».
- [ ] **Провести ручную приёмку — тестирование.** На чистом Compose-стенде пройти сценарии администратора и оператора из [критериев приёмки](acceptance.md). Проверить синтетическую симуляцию и replay, паузу и возобновление, монитор и карточку коровы, ветзапись задним числом и историю её исправлений, подтверждение и закрытие уведомления. Проверить восстановление после разрыва WebSocket и сбоев ML и RabbitMQ. Сохранить ожидаемый и фактический результат по каждому сценарию.
- [ ] **Дополнить и прогнать автотесты — тестирование.** Переиспользовать проверки Go, Python, HTTP и Playwright. Добавить регрессии для массовых ложных тревог в обычном учебном сценарии, сохранения оставшегося времени и позиции replay при паузе, обновления REST-снимка при переподключении WebSocket и обработки накопленных заданий после восстановления ML. На отдельном стенде прогнать нагрузку на 200 и 1 000 коров. Зафиксировать конфигурацию стенда, скорость записи, HTTP RPS, p95 API, задержку WebSocket и ошибки.
- [ ] **Проверить безопасность — тестирование.** Проверить зависимости, контейнерные образы, обращение с секретами и конфигурацию Compose. Проверить серверные ограничения ролей и доступа между фермами в REST и WebSocket, защиту от CSRF, отзыв сессий и валидацию входных данных. Зафиксировать находки по критичности. Подтверждённые высокие и критические риски закрыть до сдачи с повторной проверкой.

- [ ] **Проверить резервное копирование и восстановление PostgreSQL — тестирование.** На отдельном стенде выполнить процедуры из [руководства по эксплуатации](operations.md). Убедиться, что восстановленные данные доступны для чтения, и проверить откат миграций по инструкции.

## Work split
- Backend: Go API, auth, manual records, SQL; IoT: simulator/ingest; ML: datasets/model/Python; DevOps: Compose/RabbitMQ/Nginx/CI; BI: analytics/dashboard specs and implementation support; R&D: metric definitions, research, UX and acceptance tests.
- Nominate one accountable React implementer; do not assume BI analyst alone can deliver a full frontend.

## Agent session workflow
1. Pick ONE milestone and ONE bounded task.
2. Read root AGENTS, relevant local AGENTS, and ONLY the contract docs required.
3. Write a brief file-change plan, implement, run affected checks.
4. Report what was built, changed contracts, tests and blockers in the completion summary.
5. Start a new agent session for another bounded task; keep instructions stable during a session.
