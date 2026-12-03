# Current tasks

- [ ] Run the Compose acceptance checks against the current build, including role and farm isolation, broker failure, and continued ingestion during an ML outage. Use the scripts in [the operations guide](operations.md) and check the results against [the acceptance criteria](acceptance.md).
- [ ] Verify WebSocket recovery in a browser. Interrupt the connection during simulation, then confirm that reconnect fetches a fresh REST snapshot and live updates resume.
- [ ] Run the baseline load scenario with 200 cows and the extended scenario with 1,000 cows in a controlled environment. Record hardware, payload size, metric rates, message throughput, HTTP requests and database writes per second, API p95, WebSocket lag, and failures.
- [ ] Verify PostgreSQL backup and restore on a disposable stack using the [operations guide](operations.md). Confirm that restored data is readable and that migration rollback behaves as documented.
