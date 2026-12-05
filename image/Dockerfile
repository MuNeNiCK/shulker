# syntax=docker/dockerfile:1
# Shulker's one disk image for every server: a light machine's (its kernel is Tidemark's own: no kernel, no boot
# loader here). Debian 13 with systemd, the guest agent (the page writes the server's settings and runs commands
# through it), Temurin's JREs 8, 17, 21 and 25, and Shulker's scripts (rootfs/: install the server the settings name,
# run it on the machine's console). No cloud-init and no apt at boot: the page reads the disk from its URL as the
# guest reads it, so a server fetches only the JRE it runs on. Built by image/build.sh.

# Shulker's relay for Bedrock players (relay/), built for the guest
FROM rust:1-trixie AS relay
WORKDIR /src
COPY relay/Cargo.toml relay/Cargo.lock ./
COPY relay/src ./src
RUN cargo build --release --locked

FROM debian:trixie AS system
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      systemd systemd-sysv systemd-resolved udev dbus iproute2 procps less \
      ca-certificates curl jq unzip util-linux qemu-guest-agent libcurl4t64 \
 && apt-get clean && rm -rf /var/lib/apt/lists/*

# Temurin's JREs, pinned and checked against Adoptium's checksums
ARG JRE_8="jdk8u514-b01 b3e38dc60261a548fe83d297bf6faf7880f1b84f7d48e5741f3c6f3c3021cd4d https://github.com/adoptium/temurin8-binaries/releases/download/jdk8u514-b01/OpenJDK8U-jre_x64_linux_hotspot_8u514b01.tar.gz"
ARG JRE_17="jdk-17.0.21.1+2 5a092a0bc21de4c3d855480edd7945be9cfe157b38cdb84dac280511893bb009 https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.21.1%2B2/OpenJDK17U-jre_x64_linux_hotspot_17.0.21.1_2.tar.gz"
ARG JRE_21="jdk-21.0.13.1+2 18f44fab9065217f3ba61d0eef8a7b5f3c3713aa7293001b0d4ac10ede3850f0 https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jre_x64_linux_hotspot_21.0.13.1_2.tar.gz"
ARG JRE_25="jdk-25.0.5.1+2 2edef9e4f81ec5ee426d023336d4cfbd7b4644e99884e7a73a6a867b70b17acf https://github.com/adoptium/temurin25-binaries/releases/download/jdk-25.0.5.1%2B2/OpenJDK25U-jre_x64_linux_hotspot_25.0.5.1_2.tar.gz"
RUN set -eu; \
    for spec in "8 $JRE_8" "17 $JRE_17" "21 $JRE_21" "25 $JRE_25"; do \
      set -- $spec; \
      curl -fsSL -o /tmp/jre.tar.gz "$4"; \
      echo "$3  /tmp/jre.tar.gz" | sha256sum -c -; \
      mkdir -p "/opt/java/$1"; \
      tar -xzf /tmp/jre.tar.gz -C "/opt/java/$1" --strip-components=1; \
      rm /tmp/jre.tar.gz; \
      "/opt/java/$1/bin/java" -version; \
    done

# The server runs as minecraft; its files are in its home, /srv/shulker; what it downloads is kept in
# /var/cache/shulker
RUN useradd -r -m -d /srv/shulker -s /usr/sbin/nologin minecraft \
 && install -d -o minecraft -g minecraft /var/cache/shulker \
 && install -d /etc/shulker
COPY rootfs/ /
COPY --from=relay /src/target/release/shulker-bedrock-relay /opt/shulker/bin/
RUN chmod 0755 /opt/shulker/bin/*

COPY <<EOF /etc/systemd/network/80-dhcp.network
[Match]
Name=en* eth*

[Network]
DHCP=ipv4
EOF
# (the kernel's messages stay in its log, dmesg: only its errors come to the console, which is the server's)
COPY <<"EOF" /etc/sysctl.d/20-quiet-console.conf
kernel.printk = 3 4 1 3
EOF
# (the kernel mounts the root read-only: systemd mounts it again as fstab says)
COPY <<EOF /etc/fstab
/dev/vda1 / ext4 defaults,noatime 0 0
EOF
# The machine's console is the server's (shulker.service): no login prompt on it. Nothing else runs at boot but the
# network and the guest agent (started when its port appears): the page starts the server (systemctl start shulker),
# after writing its settings, or keeps the machine without it (to see and change the server's files).
RUN systemctl enable systemd-networkd systemd-resolved \
 && systemctl mask serial-getty@hvc0.service getty@tty1.service \
 && systemctl disable apt-daily.timer apt-daily-upgrade.timer

# The disk: one partition, an ext4 file system of the system above, 16 GiB (sparse until written), as qcow2 with
# zstd-compressed clusters (Tidemark reads them).
FROM debian:trixie AS disk
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends e2fsprogs fdisk qemu-utils \
 && apt-get clean && rm -rf /var/lib/apt/lists/*
COPY --from=system / /rootfs
# (Docker puts its own over these three while the system is built)
RUN echo shulker > /rootfs/etc/hostname \
 && printf '127.0.0.1 localhost\n127.0.1.1 shulker\n' > /rootfs/etc/hosts \
 && ln -sf ../run/systemd/resolve/stub-resolv.conf /rootfs/etc/resolv.conf
RUN truncate -s 16G /disk.raw \
 && echo 'start=2048, type=83' | sfdisk -q --label dos /disk.raw \
 && mkfs.ext4 -q -L root -d /rootfs -E offset=1048576 /disk.raw $(( 16 * 1024 * 1024 - 1024 ))k \
 && qemu-img convert -c -o compression_type=zstd -O qcow2 /disk.raw /shulker-x86_64.qcow2 \
 && rm /disk.raw

FROM scratch
COPY --from=disk /shulker-x86_64.qcow2 /
