#ifndef __CLOUD_APP_H__
#define __CLOUD_APP_H__

#ifdef __cplusplus
extern "C" {
#endif

#include "main.h"

/* Uplink frame: [0xAA][0x55][type][len_lo][len_hi][payload][xor of type..payload].
 * Downlink stays plain "CMD:payload\n" text lines (no binary goes downstream). */
#define CLOUD_FRAME_TYPE_TEXT       0x01U
#define CLOUD_FRAME_TYPE_AUDIO      0x02U    /* raw 16kHz PCM (legacy) */
#define CLOUD_FRAME_TYPE_ADPCM      0x03U    /* 8kHz IMA-ADPCM (compressed) */
#define CLOUD_FRAME_MAX_PAYLOAD     1024U

void CLOUD_APP_Init(void);
void CLOUD_APP_Poll(void);
HAL_StatusTypeDef CLOUD_APP_SendFrame(uint8_t type, const uint8_t *payload, uint16_t length);
void CLOUD_APP_NotifyRecord(uint8_t start, uint32_t frames, uint32_t bytes);

#ifdef __cplusplus
}
#endif

#endif
