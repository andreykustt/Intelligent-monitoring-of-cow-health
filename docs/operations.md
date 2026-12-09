# Запуск и эксплуатация

## Локальный запуск

Требуются Docker Engine и Docker Compose. Для проверок на хосте — Go согласно `services/go.mod`, Node 22, Python 3.

```sh
python3 scripts/init_env.py
docker compose config -q
docker compose up -d --build
```

Открыть http://localhost:8080. Логины: `admin`, `operator`. Соответствующие пароли находятся **только** в локальном `.env` (`ADMIN_PASSWORD`, `OPERATOR_PASSWORD`). Не публиковать этот файл. Генератор конфигурации не перезаписывает существующий файл. При ручном задании паролей БД/брокера используйте URL-safe символы или URL-encoding в URL подключения. Пароли пользователей — 12–72 байта.

Seed создаёт учебную ферму, 200 животных и датчики. Повтор seed не сбрасывает изменённые пароли. Смена `.env` не меняет уже созданные учётные записи/пароли существующих volumes. Для пользователя используйте экран сброса пароля; настройки БД/брокера меняйте средствами соответствующего сервиса.

## Проверки

```sh
cd services
go test ./...
go vet ./...
cd ../frontend
npm ci
npm run generate:api
npm run lint
npm run build
cd ..
python3 scripts/smoke.py
python3 scripts/demo_replay.py
```

Браузерные тесты: из frontend `npx playwright install --with-deps chromium`, затем `npm run test:e2e`. Тесты читают локальные демо-пароли из `.env`, не выводят их. Smoke создаёт новые учебные записи; браузерный тест администратора регистрирует тестовое животное. Используйте отдельную демонстрационную БД.

ML проверяется при сборке образа: offline training, pytest и ruff. Повторно: `docker compose exec ml-service python -m pytest -q` и `docker compose exec ml-service python -m ruff check .` (runtime cache goes to /tmp). Модель не переобучается в HTTP запросе.

## Демонстрация

1. Администратор открывает «Симуляции» и запускает 200 животных, 9 метрик с интервалом 5000 мс. Это целевые 360 событий/с, не гарантия фактической скорости.
2. Оператор открывает монитор и карточку. Значения появляются после commit worker; 202 ingest означает только подтверждение брокера.
3. Добавляет ручное наблюдение, исправляет, открывает историю.
4. Для заполнения часового ML-окна без часа ожидания выполните `python3 scripts/demo_replay.py`: 180 исторических синтетических показаний воспроизводятся со скоростью 100x, примерно за 36 секунд. После обработки analyzer уведомление появится для COW-001.
5. Подтверждает и закрывает уведомление с комментарием.
6. `docker compose stop ml-service`: новые измерения продолжают поступать. После `docker compose start ml-service` сохранённые задания анализа повторяются.
7. Отключает/включает сеть браузера: WS переподключается, REST повторно загружает актуальные данные.

## Остановка и диагностика

```sh
docker compose ps
docker compose logs --tail 100 api-service data-worker ingest-service ml-analyzer
docker compose down
```

`down` сохраняет volumes. Не используйте `down -v` для обычной остановки. Внутренние сервисы не имеют опубликованных портов. Веб-приложение привязано к loopback; при выносе наружу настройте HTTPS, APP_ORIGIN и COOKIE_SECURE=true, не открывайте БД/брокер наружу.

При недоступности брокера ingest возвращает 503; симулятор повторяет тот же event_id до 5 раз, затем завершает запуск с ошибкой. Новый процесс симулятора не возобновляет неоднозначный старый запуск: отмечает его failed. Создайте новый запуск. Настройка интервалов не меняет число животных/режим работающей симуляции. Продолжительность считается по настенным часам, включая паузу.

Worker ACK выполняется после commit. Некорректные/неизвестные события направляются в `telemetry.dead`; повторяемые ошибки ограничены delivery limit quorum-очереди. Outbox и анализ используют сохранённое состояние, WS остаётся best-effort.

## Миграции и резервная копия

Migration runner применяет `*.up.sql` под advisory lock и записывает их имена в `schema_migrations`. API не меняет схему при запуске. Применённые миграции сохраняйте в исходном виде, изменения оформляйте отдельной миграцией.

### Резервная копия и восстановление

Выполняйте из корня репозитория в POSIX-совместимой оболочке. Учётные данные берутся внутри контейнера. Создайте архив исходной БД, затем новую БД из `template0`. Если создание БД завершилось ошибкой, остановитесь до восстановления. Выберите новое свободное имя, если `cowhealth_restore` уже занято.

```sh
set -e
umask 077
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > backup.dump
docker compose exec -T postgres sh -c 'createdb -U "$POSTGRES_USER" --template=template0 cowhealth_restore'
docker compose exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d cowhealth_restore --no-owner --single-transaction' < backup.dump
```

Перед использованием восстановленной БД сверяйте прикладные данные и связи запросами. Храните архив с ограниченным доступом и вне Git. Retention и автоматическое удаление истории не включены.

### Проверка отката миграций

На одноразовом стенде создайте вторую чистую БД `cowhealth_rollback` и восстановите в неё тот же архив. Прикладные сервисы должны оставаться подключёнными к исходной БД. Сначала запросите список `schema_migrations` на копии. Откатывайте только последнюю применённую миграцию. Например, если последняя миграция — `003_prediction_herd_evidence.up.sql`:

```sh
set -e
docker compose exec -T postgres sh -c 'createdb -U "$POSTGRES_USER" --template=template0 cowhealth_rollback'
docker compose exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d cowhealth_rollback --no-owner --single-transaction' < backup.dump
docker compose exec -T postgres sh -c 'psql -X -U "$POSTGRES_USER" -d cowhealth_rollback -v ON_ERROR_STOP=1 -c "SELECT name FROM schema_migrations ORDER BY name;"'
docker compose exec -T postgres sh -c '
  test "$POSTGRES_DB" != cowhealth_rollback || exit 1
  psql -X -U "$POSTGRES_USER" -d cowhealth_rollback -v ON_ERROR_STOP=1 --single-transaction \
    -c "SELECT pg_advisory_xact_lock(127001)" -f - -c "$1"
' rollback "DELETE FROM schema_migrations WHERE name = '003_prediction_herd_evidence.up.sql';" \
  < infrastructure/migrations/003_prediction_herd_evidence.down.sql
```

Down SQL и удаление записи из журнала выполняются в одной транзакции. Для следующего шага сверяйте последнюю запись журнала и меняйте оба имени файлов в команде. Значения удалённых столбцов возвращаются из бэкапа.

| Откат | Ожидаемое состояние копии |
|---|---|
| `003` | Удалён `ml_predictions.herd_evidence` вместе с его значениями. Сохраняются `metric_summary`, прогнозы и связанные данные. |
| `002` | Удалён `ml_predictions.metric_summary` вместе с его значениями. Сохраняются столбцы и данные исходной схемы. |
| `001` | Удалены все прикладные таблицы и данные. Остаётся пустая служебная таблица `schema_migrations`. |

### Воспроизводимая проверка M7

```sh
python3 scripts/run_stack_check.py check_pg_recovery
```

Команда поднимает отдельный Compose-проект со своим портом и томами, загружает синтетические записи и выполняет описанные операции. SQL-проверки сверяют ферму, животное, датчик, симуляцию, телеметрию, ручное наблюдение с двумя ревизиями, прогноз, уведомление и действие оператора. Откаты применяются только к второй копии. После них проверяется читаемость исходной БД и первой копии. Временный архив и стенд удаляются автоматически.

В проверке M7 оба восстановления прошли в изначально пустые БД. Проверенные строки и связи совпали с исходником. Все три отката дали состояния из таблицы выше. Исходная БД и первая копия сохранили контрольные данные после отката `001` во второй копии. Проверка охватывает логический бэкап одной БД; глобальные роли и восстановление на момент времени требуют отдельных испытаний. [Прогон GitHub Actions](https://github.com/andreykustt/Intelligent-monitoring-of-cow-health/actions/runs/48248290169/job/148112123821).
