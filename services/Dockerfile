FROM golang:1.26.10-alpine@sha256:87c65a688975c0b1d4585d204874c45ca78354670e3a5f11368c5a492303d696 AS build
WORKDIR /src
COPY services/go.mod services/go.sum ./
RUN go mod download
COPY services/ .
ARG SERVICE=api-service
RUN CGO_ENABLED=0 go build -trimpath -o /app ./cmd/${SERVICE}
FROM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f
RUN sed -i 's|dl-cdn.alpinelinux.org|dl-3.alpinelinux.org|' /etc/apk/repositories \
    && apk upgrade --no-cache && adduser -D -u 10001 app
COPY --from=build /app /app
COPY infrastructure/migrations /migrations
ENV MIGRATIONS_DIR=/migrations
USER app
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s CMD wget -q -O /dev/null http://localhost:8080/health/ready || exit 1
ENTRYPOINT ["/app"]
