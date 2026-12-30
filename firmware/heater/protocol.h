// Protocollo riscaldatori AirHeaterBLE (famiglie AA55 / AA66, in chiaro o XOR "password").
// Riferimento: libreria diesel-heater-ble 0.3.16. Nessuna dipendenza Arduino: si prova anche sul PC.
#pragma once
#include <stdint.h>
#include <stddef.h>
#include <string.h>

enum { CMD_STATUS = 1, CMD_MODE = 2, CMD_POWER = 3, CMD_SET = 4 };
enum { MODE_LEVEL = 1, MODE_TEMP = 2 };

struct HeaterStatus {
  bool on;          // acceso
  int step;         // 0 attesa, 1 autotest, 2 accensione, 3 acceso, 4 raffreddamento, 6 ventilazione
  int mode;         // 1 livello, 2 temperatura
  int setTemp;      // gradi C, -1 se non disponibile
  int level;        // 1..10, -1 se non disponibile
  float room;       // ambiente, gradi C
  int body;         // corpo riscaldatore, gradi C
  float volt;
  int error;
  bool fahrenheit;  // il riscaldatore ragiona in F
};

inline void buildCommand(uint8_t out[8], int cmd, int arg, int passkey) {
  out[0] = 0xAA; out[1] = 0x55;
  out[2] = passkey / 100; out[3] = passkey % 100;
  out[4] = cmd; out[5] = arg % 256; out[6] = (arg / 256) % 256;
  out[7] = (out[2] + out[3] + out[4] + out[5] + out[6]) % 256;
}

inline int s16(int v) { return v > 32767 ? v - 65536 : v; }
inline int clampi(int v, int lo, int hi) { return v < lo ? lo : (v > hi ? hi : v); }

inline bool parseStatus(const uint8_t *in, size_t len, HeaterStatus &s) {
  uint8_t d[64];
  if (len < 17 || len > sizeof(d)) return false;
  memcpy(d, in, len);
  bool encrypted = false;
  if (!(d[0] == 0xAA && (d[1] == 0x55 || d[1] == 0x66))) {
    if (len < 48) return false;
    const char *key = "password";
    for (size_t i = 0; i < 48; i++) d[i] ^= key[i % 8];
    if (!(d[0] == 0xAA && (d[1] == 0x55 || d[1] == 0x66))) return false;
    encrypted = true;
  }
  bool aa66 = d[1] == 0x66;
  if (aa66 && !encrypted && len < 18) return false;

  s.on = d[3] != 0;
  s.step = d[5];
  s.mode = d[8];
  s.setTemp = -1; s.level = -1; s.fahrenheit = false;

  if (encrypted) {
    s.fahrenheit = aa66 && d[27] == 1;
    int t = s.fahrenheit ? ((d[9] - 32) * 5 + 4) / 9 : d[9];
    s.setTemp = clampi(t, 8, 36);
    s.level = clampi(d[10], 1, 10);
    s.volt = (256 * d[11] + d[12]) / 10.0f;
    s.body = s16(256 * d[13] + d[14]);
    s.room = s16(256 * d[32] + d[33]) / 10.0f;
    int raw = aa66 ? d[35] : d[4];
    s.error = (aa66 && d[44] != 6) ? (raw & 0x3F) : raw;
  } else {
    if (s.mode == MODE_LEVEL) s.level = d[9];
    else if (s.mode == MODE_TEMP) { s.setTemp = d[9]; s.level = d[10] + 1; }
    else s.level = d[10] + 1;
    s.volt = (256 * d[12] + d[11]) / 10.0f;
    s.body = s16(256 * d[14] + d[13]);
    s.room = (float)s16(256 * d[16] + d[15]);
    s.error = aa66 ? (d[17] & 0x3F) : d[4];
    if (aa66 && s.level >= 0) s.level = clampi(s.level, 1, 10);
  }
  return true;
}
