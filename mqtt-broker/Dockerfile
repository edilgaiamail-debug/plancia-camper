FROM eclipse-mosquitto:2
USER root
COPY mosquitto.conf /mosquitto/config/mosquitto.conf
COPY start.sh /start.sh
RUN chmod +x /start.sh && mkdir -p /mosquitto/data && chown -R mosquitto:mosquitto /mosquitto
EXPOSE 1883
ENTRYPOINT ["/start.sh"]
