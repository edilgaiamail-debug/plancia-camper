// Ponte riscaldatore VEVOR <-> plancia Adria 1989 (ESP32 WROOM-32U)
#include <WiFiManager.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <NimBLEDevice.h>
#include <ArduinoJson.h>
#include "protocol.h"

extern const uint8_t bundle_start[] asm("_binary_x509_crt_bundle_start");
extern const uint8_t bundle_end[] asm("_binary_x509_crt_bundle_end");

const int PASSKEY = 1234;            // codice di fabbrica del riscaldatore
const uint32_t STATUS_MS = 4000;     // lettura Bluetooth
const uint32_t SYNC_MS = 12000;      // scambio con la plancia
const uint32_t SAVE_MS = 36000;      // se nulla cambia, salva lo stato solo ogni tanto

Preferences prefs;
String site, code;
NimBLEClient *client = nullptr;
NimBLERemoteCharacteristic *chr = nullptr;
HeaterStatus st;
uint32_t stAt = 0, lastStatus = 0, lastSync = 0, wifiOkAt = 0;
String savedBody;                   // ultimo stato salvato dalla plancia
uint32_t savedAt = 0;
portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;

void onNotify(NimBLERemoteCharacteristic *, uint8_t *data, size_t len, bool) {
  HeaterStatus s;
  if (parseStatus(data, len, s)) {
    portENTER_CRITICAL(&mux); st = s; stAt = millis(); portEXIT_CRITICAL(&mux);
  }
}

bool fresh() { return stAt != 0 && millis() - stAt < 15000; }

bool send(int cmd, int arg) {
  if (!chr || !client || !client->isConnected()) return false;
  uint8_t p[8];
  buildCommand(p, cmd, arg, PASSKEY);
  return chr->writeValue(p, sizeof(p), false);
}

void connectHeater() {
  chr = nullptr;
  NimBLEScan *scan = NimBLEDevice::getScan();
  scan->setActiveScan(true);
  NimBLEScanResults found = scan->getResults(5000, false);
  const NimBLEAdvertisedDevice *best = nullptr;
  for (int i = 0; i < found.getCount(); i++) {
    const NimBLEAdvertisedDevice *d = found.getDevice(i);
    if (String(d->getName().c_str()).startsWith("BYD-") && (!best || d->getRSSI() > best->getRSSI())) best = d;
  }
  if (!best) { Serial.println("Riscaldatore non trovato"); scan->clearResults(); return; }
  if (!client) client = NimBLEDevice::createClient();
  if (client->connect(best)) {
    NimBLERemoteService *svc = client->getService("ffe0");
    if (svc) chr = svc->getCharacteristic("ffe1");
    if (chr && chr->subscribe(true, onNotify)) Serial.println("Riscaldatore collegato");
    else { chr = nullptr; client->disconnect(); }
  }
  scan->clearResults();
}

// Esegue un comando ricevuto dalla plancia. Senza una lettura recente non fa nulla.
void execute(const String &action) {
  if (!fresh()) return;
  HeaterStatus s = st;
  if (action == "on" && !s.on) send(CMD_POWER, 1);
  else if (action == "off" && s.on) send(CMD_POWER, 0);
  else if (action == "tup" || action == "tdown" || action == "vup" || action == "vdown") {
    bool temp = action[0] == 't';
    int mode = temp ? MODE_TEMP : MODE_LEVEL;
    if (s.mode != mode) {              // prima passa alla modalita' giusta, poi rilegge
      uint32_t before = stAt;
      send(CMD_MODE, mode);
      delay(700); send(CMD_STATUS, 0); delay(900);
      if (stAt == before || st.mode != mode) return;
      s = st;
    }
    int delta = action.endsWith("up") ? 1 : -1;
    if (temp && s.setTemp >= 0) {
      int t = clampi(s.setTemp + delta, 8, 36);
      send(CMD_SET, s.fahrenheit ? (t * 9 + 2) / 5 + 32 : t);
    } else if (!temp && s.level >= 0) send(CMD_SET, clampi(s.level + delta, 1, 10));
  } else return;
  delay(500);
  send(CMD_STATUS, 0);
  delay(700);
}

void sync() {
  WiFiClientSecure tls;
  tls.setCACertBundle(bundle_start, bundle_end - bundle_start);
  HTTPClient http;
  http.setTimeout(8000);
  if (!http.begin(tls, "https://" + site + "/api/heater?device=1")) return;
  http.addHeader("Content-Type", "application/json");
  http.addHeader("x-plancia-key", code);
  JsonDocument doc;
  doc["connected"] = chr != nullptr && client && client->isConnected();
  if (fresh()) {
    HeaterStatus s = st;
    doc["on"] = s.on; doc["step"] = s.step; doc["mode"] = s.mode;
    if (s.setTemp >= 0) doc["set"] = s.setTemp;
    if (s.level >= 0) doc["level"] = s.level;
    doc["room"] = s.room; doc["body"] = s.body; doc["volt"] = s.volt; doc["error"] = s.error;
  }
  String state;
  serializeJson(doc, state);
  bool save = state != savedBody || millis() - savedAt >= SAVE_MS;   // risparmia comandi del piano gratuito
  doc["save"] = save;
  String body;
  serializeJson(doc, body);
  int status = http.POST(body);
  Serial.printf("Plancia: %d\n", status);
  if (status == 200) {
    if (save) { savedBody = state; savedAt = millis(); }
    JsonDocument reply;
    if (!deserializeJson(reply, http.getString())) {
      const char *cmd = reply["command"];
      if (cmd) { String a = cmd; http.end(); execute(a); lastSync = 0; return; }
    }
  }
  http.end();
}

void setup() {
  Serial.begin(115200);
  pinMode(0, INPUT_PULLUP);          // tasto BOOT: tenerlo premuto per rifare la configurazione
  prefs.begin("heater");
  site = prefs.getString("site", "");
  code = prefs.getString("code", "");

  WiFiManager wm;
  WiFiManagerParameter pSite("site", "Indirizzo della plancia (es. nome.vercel.app)", site.c_str(), 80);
  WiFiManagerParameter pCode("code", "Codice privato della plancia", "", 80);
  wm.addParameter(&pSite);
  wm.addParameter(&pCode);
  wm.setSaveParamsCallback([&]() {
    String s = pSite.getValue(), c = pCode.getValue();
    s.trim(); c.trim(); s.replace("https://", "");
    int slash = s.indexOf('/');
    if (slash >= 0) s = s.substring(0, slash);
    if (s.length()) { site = s; prefs.putString("site", site); }
    if (c.length()) { code = c; prefs.putString("code", code); }
  });
  wm.setConfigPortalTimeout(300);
  delay(3000);
  bool reconfigure = digitalRead(0) == LOW || !site.length() || !code.length();
  bool ok = reconfigure ? wm.startConfigPortal("Riscaldatore-Adria") : wm.autoConnect("Riscaldatore-Adria");
  if (!ok) ESP.restart();

  NimBLEDevice::init("");
  wifiOkAt = millis();
}

void loop() {
  if (WiFi.status() == WL_CONNECTED) wifiOkAt = millis();
  else if (millis() - wifiOkAt > 120000) ESP.restart();

  if (!chr || !client || !client->isConnected()) { chr = nullptr; connectHeater(); }
  if (millis() - lastStatus >= STATUS_MS) { lastStatus = millis(); send(CMD_STATUS, 0); }
  if (WiFi.status() == WL_CONNECTED && millis() - lastSync >= SYNC_MS) { lastSync = millis(); sync(); }
  delay(50);
}
