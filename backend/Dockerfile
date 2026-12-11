FROM maven:3.9.9-eclipse-temurin-21 AS build
WORKDIR /app
COPY pom.xml .
COPY src src
RUN mvn -B verify
FROM eclipse-temurin:21-jre
WORKDIR /app
COPY --from=build /app/target/ner-logix.jar app.jar
USER 10001:10001
ENTRYPOINT ["java", "-jar", "app.jar"]
