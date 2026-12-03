# ML scope and validity

## MVP goal
Detect unusual patterns in cow telemetry. The educational deployment uses synthetic time series. Real, legally reusable open datasets can support a separate evaluation with documented provenance.

## Offline workflow
1. Record dataset URL, license, columns, animal count, timestamp coverage, missingness in dataset card.
2. Inspect per-cow time series and temporal resolution; choose ONLY genuinely present features.
3. Aggregate windows and build per-animal baselines carefully; store feature schema and missing-data behavior.
4. Split by time and, where possible, animal; prevent overlapping window leakage.
5. Evaluate anomalous pattern detection on held-out data; report limitations, false alerts, reproducibility.
6. Export a versioned preprocessing+model artifact from trusted training pipeline.

## Inference workflow
- Go `ml-analyzer` schedules analysis independently from ingest, computes valid windows, sends versioned feature payload to Python `/predict`.
- Python returns one of `anomaly`, `no_anomaly`, `insufficient_data`. Score is NOT probability of illness.
- Manual lab/milking data initially contributes to trend/rule analysis, not automatically to the trained model; introduce a multimodal model only if adequate aligned data exists.
- Validate data freshness: do not merge a two-week-old lab result with current vitals as if simultaneous.
- Repeated unusual readings should update/dedupe alerts rather than emit endless new ones.
- Track evaluation and model version in docs; never promise predefined accuracy without evidence.

## Модель в сервисе

`synthetic-lof-v1` — `StandardScaler` и Local Outlier Factor с 35 соседями и `novelty=True`. При сборке ML-образа `train.py` обучает модель офлайн и сохраняет модель, предобработку, версию схемы и порог. FastAPI загружает этот артефакт при старте. Версию можно проверить через `/health/ready`, свежий результат с ней виден в журнале наблюдений коровы.

Schema 1 features, ordered: mean/stddev/linear slope per minute for body_temperature_c, heart_rate_bpm, activity_index. Analyzer aggregates each metric into minute means over the preceding 60 minutes; each needs at least 48 covered minute bins. Five-minute window ends; absent features produce insufficient_data. Late manual records do not rewrite prior predictions. ML outages leave durable jobs pending with bounded 30s retry delay.

Оценка в `/predict` — разница между оценкой LOF и порогом, подобранным на валидации. Положительное значение соответствует `anomaly`, ноль или отрицательное — `no_anomaly`. Сравнивать величины оценок имеет смысл внутри одной версии модели. `synthetic-iforest-v1` остаётся исходной моделью в эксперименте и версией ранее сохранённых результатов.

Для новых аномалий сохраняются использованные моделью агрегаты по каждой метрике: среднее, разброс и тренд. Оператор видит их в уведомлении за период анализа. LOF оценивает сочетание признаков целиком, поэтому сводка не указывает вклад отдельных метрик.

После пересборки следующие задания выполняются новой моделью. Завершённые окна сохраняются с исходной версией. Явный перерасчёт истории и обработка поздних данных входят в P1-05.

## P1-04. Учебное сравнение на временных рядах

После создания `.env` по README сравнение запускается из корня репозитория одной командой. PostgreSQL для самого сравнения не требуется.

```sh
docker compose run --build --quiet-build --rm --no-deps -T ml-service python evaluate.py
```

Команда печатает JSON с описанием набора, порогами, результатами валидации и теста, разбивкой по частоте замеров и временем вычисления оценки.

**Происхождение данных.** `evaluate.py` генерирует шесть часов учебных измерений на корову с seed 42 и интервалом 1, 5, 10, 15, 30 или 60 секунд. Базовые значения и относительный шум 2,5% взяты из симулятора проекта. Для части коров добавлены индивидуальные сдвиги, плавные колебания или 20-минутные пропуски пульса. Эффект искусственного отклонения нарастает за первые 10 минут. Четыре типа эпизодов меняют температуру, пульс с активностью, только активность либо все три метрики.

**Разделение и расчёт.** Обучение использует 48 коров за 1 января 2026 года, валидация и тест — по 36 других коров за 2 и 3 января. Все даты UTC. В обучении только обычные сценарии, а на валидации и в тесте по 24 эпизода. Окно — `[конец − 60 минут, конец)`, шаг — 5 минут, нужно не менее 48 минутных средних по каждой метрике. Считаются среднее, популяционное стандартное отклонение и наклон относительно фактического времени в минутах. Чтобы проверить все девять значений и границу покрытия 47/48 минут, на работающем Compose-стенде выполнить `python3 scripts/check_ml_features.py`. Скрипт выполняет тот же SQL, который встроен в Go-анализатор, на временной таблице.

**Метрики и выбор.** Ложное срабатывание — превышение порога в пригодном окне без пересечения с эпизодом. Эпизод считается обнаруженным, если первое срабатывание произошло после его начала и до его завершения включительно. Время обнаружения отсчитывается от начала эпизода. Для кандидатов порог выбирается на нормальных окнах валидации с экспериментальным ориентиром 3%. Исходный Isolation Forest сравнивается со своим порогом 0. Кандидат выбирается по числу найденных эпизодов на валидации среди моделей, уложившихся в заданный ориентир. На независимом тесте считаются фактические показатели.

| Модель | Ложные тревоги на тесте | Обнаруженные эпизоды | Медиана задержки, мин | Оценка окна, мкс |
|---|---:|---:|---:|---:|
| Исходный Isolation Forest | 1338 / 1602 (83,5%) | 23 / 24 | 3 | ≈ 3,5 |
| Isolation Forest на рядах | 29 / 1602 (1,8%) | 12 / 24 | 9,5 | ≈ 4,2 |
| LOF на рядах (`novelty=True`) | 76 / 1602 (4,7%) | 21 / 24 | 10 | ≈ 20 |

LOF выбран по результатам валидации. Он нашёл 21 из 24 эпизодов при 48 ложных тревогах из 1621 нормального окна. Isolation Forest на рядах нашёл 12 эпизодов при том же числе ложных тревог. Отдельная проверка и обучение с несколькими частотами понадобились, потому что вариант, обученный только на пятисекундных рядах, часто срабатывал на обычных данных с замером раз в минуту. В расширенном тесте при замерах раз в минуту получено 6 ложных тревог из 267 нормальных окон. Числа описывают синтетические сценарии. Время оценки измерено пакетно внутри ML-контейнера, без агрегации, HTTP и ожидания очереди.
