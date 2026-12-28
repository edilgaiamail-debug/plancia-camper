#!/bin/sh
set -eu
: "${MQTT_USERNAME:=brightems}"
: "${MQTT_PASSWORD:?MQTT_PASSWORD must be set}"
rm -f /mosquitto/config/passwd
mosquitto_passwd -b -c /mosquitto/config/passwd "$MQTT_USERNAME" "$MQTT_PASSWORD"
chown mosquitto:mosquitto /mosquitto/config/passwd
exec mosquitto -c /mosquitto/config/mosquitto.conf
