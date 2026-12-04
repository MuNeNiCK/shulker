# syntax=docker/dockerfile:1
# The edge's image (docker build edge/): shulker-edge, its WebSockets on 8080 (and on 8443 over its own TLS, given
# --https: 8080 must then take port 80 of its address), Java players on 25565, the names and the certificate in /data.

FROM rust:1-trixie AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY src ./src
RUN cargo build --release --locked && cp target/release/shulker-edge /shulker-edge

FROM gcr.io/distroless/cc-debian13
COPY --from=build /shulker-edge /shulker-edge
VOLUME /data
EXPOSE 8080 8443 25565
ENTRYPOINT ["/shulker-edge", "--http", "0.0.0.0:8080", "--java", "0.0.0.0:25565", "--names", "/data/names.json", "--tls-dir", "/data"]
