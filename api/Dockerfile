# Keep the Java line in sync with .java-version; `pnpm run check:runtime-versions` fails otherwise.
FROM maven:3.10-eclipse-temurin-25-alpine AS build
WORKDIR /app
COPY pom.xml .
RUN mvn -B dependency:go-offline --no-transfer-progress
COPY src ./src
RUN mvn -B clean package -DskipTests --no-transfer-progress

FROM maven:3.10-eclipse-temurin-25-alpine AS dev
WORKDIR /app
COPY pom.xml .
COPY src ./src
# We use spring-boot:run to keep the container running during development.
CMD ["mvn", "spring-boot:run"]

FROM eclipse-temurin:25-jre-alpine
WORKDIR /app
RUN apk add --no-cache su-exec \
    && addgroup -S -g 1001 nextdocs \
    && adduser -S -u 1001 -G nextdocs nextdocs
COPY --from=build --chown=nextdocs:nextdocs /app/target/app.jar app.jar
RUN mkdir -p /app/data/attachments && chown -R nextdocs:nextdocs /app/data
EXPOSE 8080
# Bind-mounted attachment directories start root-owned on fresh Linux hosts; ensure
# ownership of the root and any descendants before dropping privileges so the JVM never
# runs as root.
ENTRYPOINT ["sh", "-c", "set -e; if [ \"$(id -u)\" = \"0\" ]; then dir=\"${ATTACHMENT_STORAGE_PATH:-/app/data/attachments}\"; mkdir -p \"$dir\"; find \"$dir\" \\( ! -user nextdocs -o ! -group nextdocs \\) -exec chown -h nextdocs:nextdocs {} +; exec su-exec nextdocs java -jar app.jar \"$@\"; else exec java -jar app.jar \"$@\"; fi", "nextdocs-api"]
