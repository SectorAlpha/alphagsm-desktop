FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
COPY desktop.deb /tmp/desktop.deb
RUN apt-get update && apt-get install -y --no-install-recommends \
    /tmp/desktop.deb xvfb xauth dbus-x11 openbox x11vnc novnc websockify \
    gosu tini fonts-dejavu-core xdotool imagemagick python3 \
    && rm -rf /var/lib/apt/lists/* /tmp/desktop.deb \
    && useradd --create-home --uid 1001 --gid operator operator
COPY entrypoint.sh /usr/local/bin/desktop-container
RUN chmod 755 /usr/local/bin/desktop-container
EXPOSE 6080
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/desktop-container"]
