#pragma once

// Optional DSH status poller for the Tiny Engineer firmware.
// Apply with firmware-patch/apply.ps1; generate src/dsh_config.h first.
void initDshStatus();
void pollDshStatus();
