// DSH status client for Tiny Engineer (ESP32-C3).
//
// Primary transport: the PC bridge broadcasts a 1 s UDP status beacon
// (service "dsh-status", field "anim"). The robot listens on 8766 and applies
// the pose. This direction needs no inbound firewall rule on the PC.
//
// Fallback: if beacons stop, the robot also knows the bridge HTTP port from
// the beacon (or from src/dsh_config.h) and polls /status every 500 ms.
//
// Wi-Fi itself is configured by Tiny Engineer's normal setup AP; nothing about
// DSH needs configuring on the robot.

#include "dsh_status.h"

#include <Arduino.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <WiFiUdp.h>

#include <cstdio>
#include <cstring>

#include "api/commands.h"
#include "network/wifi_connect.h"
#include "serial_log.h"

#if __has_include("dsh_config.h")
#include "dsh_config.h"
#else
#define DSH_STATUS_URL ""
#define DSH_STATUS_TOKEN ""
#endif

namespace {

constexpr uint16_t kDiscoveryPort = 8766;  // also our local listen port
constexpr int kStatusPortFallback = 8765;
constexpr uint32_t kPollIntervalMs = 500;
constexpr uint32_t kRetryIntervalMs = 5000;
constexpr uint32_t kDiscoverEveryMs = 3000;
constexpr uint32_t kUdpFreshMs = 5000;
constexpr uint32_t kOfflineSleepMs = 30000;
constexpr uint32_t kContinuousRefreshMs = 4 * 60 * 1000;
constexpr uint32_t kAttentionRefreshMs = 45 * 1000;
constexpr uint32_t kBootGraceMs = 8000;
constexpr uint8_t kMaxHttpFailures = 3;

WiFiUDP udp;
bool started = false;
bool udpStarted = false;
bool lastWifi = false;
bool urlFromConfig = false;
uint32_t bootUntil = 0;
uint32_t lastPollAt = 0;
uint32_t retryAt = 0;
uint32_t lastDiscoverAt = 0;
uint32_t lastUdpAt = 0;
uint32_t lastContactAt = 0;
uint32_t appliedAt = 0;
uint8_t httpFailures = 0;
char appliedAnim[16] = "";
String bridgeUrl;

bool isContinuous(const char* name) {
  return strcmp(name, "typing") == 0 ||
         strcmp(name, "reading") == 0 ||
         strcmp(name, "thinking") == 0 ||
         strcmp(name, "waiting") == 0 ||
         strcmp(name, "talking") == 0;
}

void applyAnim(const char* name) {
  if (name == nullptr || name[0] == '\0') return;
  const uint32_t now = millis();
  const bool same = strcmp(name, appliedAnim) == 0;
  const bool attention = strcmp(name, "attention") == 0;
  const bool refreshable = attention || isContinuous(name);
  if (same && !refreshable) return;
  const uint32_t refresh = attention ? kAttentionRefreshMs : kContinuousRefreshMs;
  if (same && (now - appliedAt) < refresh) return;

  const ApiResult result = apiSetAnimation(name);
  if (!result.ok) return;
  snprintf(appliedAnim, sizeof(appliedAnim), "%s", name);
  appliedAt = now;
}

void sendDiscover() {
  udp.beginPacket(IPAddress(255, 255, 255, 255), kDiscoveryPort);
  udp.write((const uint8_t*)"DSH?", 4);
  udp.endPacket();

  // Some access points drop the limited broadcast; also try the subnet one.
  const IPAddress local = WiFi.localIP();
  const IPAddress mask = WiFi.subnetMask();
  const IPAddress bcast(
      (local[0] & mask[0]) | (uint8_t)~mask[0],
      (local[1] & mask[1]) | (uint8_t)~mask[1],
      (local[2] & mask[2]) | (uint8_t)~mask[2],
      (local[3] & mask[3]) | (uint8_t)~mask[3]);
  udp.beginPacket(bcast, kDiscoveryPort);
  udp.write((const uint8_t*)"DSH?", 4);
  udp.endPacket();
}

/**
 * Drain one pending UDP packet. A status beacon applies its anim immediately.
 * While no beacon has been seen, ask for one every 3 s.
 */
bool pollDiscovery(uint32_t now) {
  if (!udpStarted) {
    udp.stop();
    if (!udp.begin(kDiscoveryPort)) return false;
    udpStarted = true;
  }

  const int size = udp.parsePacket();
  if (size > 0) {
    char buf[192];
    const int n = udp.read(buf, sizeof(buf) - 1);
    if (n > 0) {
      buf[n] = '\0';
      JsonDocument doc;
      if (!deserializeJson(doc, buf)) {
        const char* service = doc["service"] | "";
        if (strcmp(service, "dsh-status") == 0) {
          lastUdpAt = now;
          lastContactAt = now;
          const int port = doc["port"] | kStatusPortFallback;
          IPAddress ip = udp.remoteIP();
          bridgeUrl = "http://" + ip.toString() + ":" + String(port) + "/status";
          const char* anim = doc["anim"] | "";
          if (anim[0] != '\0') applyAnim(anim);
          return true;
        }
      }
    }
  }

  if ((now - lastUdpAt) >= kDiscoverEveryMs && (now - lastDiscoverAt) >= kDiscoverEveryMs) {
    lastDiscoverAt = now;
    sendDiscover();
  }
  return false;
}

}  // namespace

void initDshStatus() {
  if (started) return;
  started = true;
  bootUntil = millis() + kBootGraceMs;
  retryAt = bootUntil;
  if (DSH_STATUS_URL[0] != '\0') {
    urlFromConfig = true;
    bridgeUrl = DSH_STATUS_URL;
    serialLogPrintln("[dsh] fixed status URL: " DSH_STATUS_URL);
  } else {
    serialLogPrintln("[dsh] listening for UDP status beacons on 8766");
  }
}

void pollDshStatus() {
  if (!started) initDshStatus();

  const bool wifi = wifiConnected();
  if (wifi && !lastWifi) {
    udp.stop();
    udpStarted = false;
    lastUdpAt = 0;
    lastContactAt = 0;
    bootUntil = millis() + kBootGraceMs;
    retryAt = bootUntil;
    if (!urlFromConfig) bridgeUrl = "";
  }
  lastWifi = wifi;
  if (!wifi) return;

  const uint32_t now = millis();
  if ((int32_t)(now - bootUntil) < 0) return;
  if ((now - lastPollAt) < kPollIntervalMs) return;
  lastPollAt = now;

  // UDP beacon path: no inbound firewall rule needed on the PC.
  pollDiscovery(now);
  if ((now - lastUdpAt) < kUdpFreshMs) return;

  if ((now - lastContactAt) > kOfflineSleepMs && strcmp(appliedAnim, "sleep") != 0) {
    applyAnim("sleep");
    serialLogPrintln("[dsh] no bridge contact, sleeping");
  }

  // Fallback: poll the HTTP endpoint (requires inbound TCP 8765).
  if ((int32_t)(now - retryAt) < 0) return;
  if (bridgeUrl.length() == 0) return;

  HTTPClient http;
  http.setConnectTimeout(800);
  http.setTimeout(1200);
  if (!http.begin(bridgeUrl)) {
    bridgeUrl = "";
    udpStarted = false;
    retryAt = now + kRetryIntervalMs;
    return;
  }
  if (DSH_STATUS_TOKEN[0] != '\0') {
    http.addHeader("Authorization", String("Bearer ") + DSH_STATUS_TOKEN);
  }

  const int code = http.GET();
  if (code == HTTP_CODE_OK) {
    const String body = http.getString();
    JsonDocument doc;
    if (!deserializeJson(doc, body)) {
      const char* anim = doc["anim"] | "";
      applyAnim(anim);
    }
    httpFailures = 0;
    lastContactAt = now;
    retryAt = now + kPollIntervalMs;
  } else {
    httpFailures++;
    retryAt = now + kRetryIntervalMs;
    if (httpFailures >= kMaxHttpFailures) {
      httpFailures = 0;
      bridgeUrl = "";
      udpStarted = false;
      lastUdpAt = 0;
      lastDiscoverAt = 0;
      serialLogPrintln("[dsh] bridge lost, re-discovering");
    }
  }
  http.end();
}
