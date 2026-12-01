# ML scope and validity

## MVP goal
Detect unusual patterns in cow telemetry, not diseases. Start with Isolation Forest on real, legally reusable open datasets if possible. Synthetic data is for integration/demo; model performance measured on synthetic scenarios is NOT clinical sensitivity/specificity.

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

## Implemented educational baseline

The checked-in training script uses synthetic feature windows only. No claim is made that a real dataset has been found or that clinical validation occurred. Replacing this baseline with legally reusable real data remains a separate research task.

Schema 1 features, ordered: mean/stddev/linear slope per minute for body_temperature_c, heart_rate_bpm, activity_index. Analyzer aggregates each metric into minute means over the preceding 60 minutes; each needs at least 48 covered minute bins. Five-minute window ends; absent features produce insufficient_data. Late manual records do not rewrite prior predictions. ML outages leave durable jobs pending with bounded 30s retry delay.

`train.py` creates 2000 independent synthetic feature windows with seed 42, uses first 1600 for training and last 400 for held-out reporting. This is a feature-level educational baseline, not a real animal/time-series validation. Pipeline: StandardScaler + IsolationForest, 150 estimators, contamination .03, random_state 42, single-threaded. Trusted build creates the artifact; HTTP cannot supply models or trigger training. Model version synthetic-iforest-v1. Report in the model image records held-out flag fraction .0275 for the pinned pipeline; this is not sensitivity/specificity or disease probability.

Known limit: finalized windows are immutable; subsequent historical telemetry does not automatically recalculate them. Replay should be sent chronologically; scheduling uses a short arrival settling delay. No multimodal training or medically supported explanations.

## P1-04. Учебное сравнение на временных рядах

После создания `.env` по README сравнение запускается из корня репозитория одной командой. PostgreSQL для самого сравнения не требуется.

```sh
docker compose run --build --quiet-build --rm --no-deps -T ml-service python evaluate.py
```

Команда печатает JSON с описанием набора, порогами, результатами валидации и теста, рекомендацией и временем вычисления оценки. Модели сравниваются офлайн. Сервис `/predict` продолжает использовать `synthetic-iforest-v1`.

**Происхождение данных.** `evaluate.py` генерирует учебные измерения с seed 42. Базовые значения и относительный шум 2,5% взяты из симулятора проекта. Офлайн-генератор добавляет индивидуальный сдвиг, плавное колебание, 20-минутный пропуск пульса у каждой четвёртой коровы и размеченные искусственные эпизоды. Четыре типа эпизодов меняют температуру, пульс с активностью, только активность либо все три метрики. За первые 10 минут эффект нарастает. Каждая корова имеет 6 часов показаний с шагом 5 секунд. Набор целиком состоит из сгенерированных измерений и меток искусственных эпизодов.

**Разделение и расчёт.** Обучение использует 32 коровы за 1 января 2026 года, валидация и тест используют по 20 других коров за 2 и 3 января. Все даты UTC. В обучении только обычные сценарии, а на валидации и в тесте по 12 эпизодов. Окно — `[конец − 60 минут, конец)`, шаг — 5 минут, нужно не менее 48 минутных средних по каждой метрике. Считаются среднее, популяционное стандартное отклонение и наклон относительно фактического времени в минутах. Чтобы проверить все девять значений и границу покрытия 47/48 минут, на работающем Compose-стенде выполнить `python3 scripts/check_ml_features.py`. Скрипт выполняет тот же SQL, который встроен в Go-анализатор, на временной таблице.

**Метрики и выбор.** Ложное срабатывание — превышение порога в пригодном окне без пересечения с эпизодом. Эпизод считается обнаруженным, если первое срабатывание произошло после его начала и до его завершения включительно. Окна восстановления, в которых сохраняются показания из эпизода, не считаются ложными тревогами. Время обнаружения отсчитывается от начала эпизода. Для новых моделей порог выбирается на нормальных окнах валидации с целевой долей ложных тревог до 3%. У текущей модели сохранён действующий порог 0. Кандидат выбирается по числу найденных эпизодов на валидации среди моделей, уложившихся в этот бюджет. Тест отдельно показывает, как результат переносится на другие ряды.

| Модель | Ложные тревоги на тесте | Обнаруженные эпизоды | Медиана задержки, мин | Оценка окна, мкс |
|---|---:|---:|---:|---:|
| Текущий Isolation Forest | 910 / 932 (97,6%) | 12 / 12 | 3,5 | ≈ 5 |
| Isolation Forest на рядах | 15 / 932 (1,6%) | 8 / 12 | 12 | ≈ 6 |
| LOF на рядах (`novelty=True`) | 36 / 932 (3,9%) | 11 / 12 | 9 | ≈ 13 |

LOF выбран для следующей проверки по результатам валидации. Он обнаружил 9 из 12 эпизодов при 28 ложных тревогах из 941 нормального окна. Isolation Forest на рядах обнаружил 8 эпизодов при том же числе ложных тревог. На независимом тесте LOF превысил ориентир 3%, а Isolation Forest уложился в него. Перед сменой рабочей модели нужна дополнительная проверка на других сценариях. У текущей модели другой способ обучения и порог, поэтому таблица сравнивает целые конфигурации. Числа описывают один синтетический набор. Время оценки измерено пакетно внутри ML-контейнера, без агрегации, HTTP и ожидания очереди.
