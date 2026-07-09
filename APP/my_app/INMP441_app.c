#include "INMP441_app.h"

#include "i2s.h"
#include "usart.h"
#include "uart_app.h"
#include "cloud_app.h"
#include "lvgl_demo.h"

#define INMP441_USE_LEFT_CHANNEL           1U
/* Each DMA half holds 512 mono samples = 32 ms @16kHz. */
#define INMP441_DMA_WORD_COUNT             2048U
#define INMP441_BLOCK_WORD_COUNT           (INMP441_DMA_WORD_COUNT / 2U)
#define INMP441_FRAME_WORD_COUNT           2U
#define INMP441_BLOCK_SAMPLE_COUNT         (INMP441_BLOCK_WORD_COUNT / INMP441_FRAME_WORD_COUNT)

/* Recording is captured at 16kHz and IMA-ADPCM encoded (4-bit/sample) into SRAM.
 * 16kHz * 0.5 byte = 8000 byte/s, so ~62KB buffer holds 8s — less data means
 * fewer frames across the thin 4G tunnel, lower probability of chunk loss. */
#define INMP441_REC_SECONDS                20U
#define INMP441_ADPCM_BUFFER_SIZE          (INMP441_REC_SECONDS * 8000U)

/* Post-recording send is rate-limited so the thin frp tunnel keeps up.
 * 512B / 200ms = ~2.5 KB/s — matches typical 4G uplink. Larger chunks
 * reduce TCP-segment count (125 vs 996), avoiding DTU serial-buffer
 * overflow (~15 KB) that caused 77% frame loss with the old 64B/32ms. */
#define INMP441_SEND_CHUNK                 512U
#define INMP441_SEND_INTERVAL_MS           200U

/* Recording state machine. */
#define INMP441_STATE_IDLE                 0U
#define INMP441_STATE_RECORDING            1U
#define INMP441_STATE_SENDING              2U

static uint32_t inmp441_dma_buffer[INMP441_DMA_WORD_COUNT];
static int16_t inmp441_pcm_buffer[INMP441_BLOCK_SAMPLE_COUNT];
static uint8_t inmp441_adpcm_buffer[INMP441_ADPCM_BUFFER_SIZE];
static uint32_t inmp441_adpcm_len = 0U;
static uint32_t inmp441_send_offset = 0U;
static uint32_t inmp441_last_send_tick = 0U;
static uint32_t inmp441_frame_count = 0U;

static volatile uint8_t inmp441_half_ready = 0U;
static volatile uint8_t inmp441_full_ready = 0U;
static volatile uint8_t inmp441_error_flag = 0U;
static volatile uint32_t inmp441_error_code = 0U;
static volatile uint8_t inmp441_state = INMP441_STATE_IDLE;
static uint8_t inmp441_started = 0U;
static uint32_t inmp441_block_count = 0U;

/* IMA ADPCM encoder state (kept across the whole recording). */
static const int16_t adpcm_step_table[89] = {
    7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
    50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230,
    253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963,
    1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327,
    3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442,
    11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767
};

static const int8_t adpcm_index_table[16] = {
    -1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8
};

static int32_t adpcm_predictor = 0;
static int32_t adpcm_step_index = 0;
static uint8_t adpcm_nibble_pending = 0U;
static uint8_t adpcm_nibble_high = 0U;

static int32_t INMP441_APP_SignExtend24(uint32_t sample24)
{
    sample24 &= 0x00FFFFFFU;

    if ((sample24 & 0x00800000U) != 0U) {
        sample24 |= 0xFF000000U;
    }

    return (int32_t)sample24;
}

static uint32_t INMP441_APP_GetPackedWord(const uint32_t *frame, uint8_t use_left_channel)
{
    if (use_left_channel != 0U) {
        return frame[0];
    } else {
        return frame[1];
    }
}

static int32_t INMP441_APP_GetSampleByChannel(const uint32_t *frame, uint8_t use_left_channel)
{
    uint32_t packed_word = INMP441_APP_GetPackedWord(frame, use_left_channel);

    /* H7 SPI/I2S presents 24-bit data RIGHT-aligned in the 32-bit RXDR
     * (unlike F4). Sign bit is bit 23. */
    return INMP441_APP_SignExtend24(packed_word);
}

static void INMP441_APP_AdpcmReset(void)
{
    adpcm_predictor = 0;
    adpcm_step_index = 0;
    adpcm_nibble_pending = 0U;
    adpcm_nibble_high = 0U;
    inmp441_adpcm_len = 0U;
}

static uint8_t INMP441_APP_AdpcmEncodeSample(int16_t sample)
{
    int32_t step = adpcm_step_table[adpcm_step_index];
    int32_t diff = (int32_t)sample - adpcm_predictor;
    int32_t diffq;
    uint8_t code = 0U;

    if (diff < 0) {
        code = 8U;
        diff = -diff;
    }

    diffq = step >> 3;

    if (diff >= step) {
        code |= 4U;
        diff -= step;
        diffq += step;
    }
    step >>= 1;
    if (diff >= step) {
        code |= 2U;
        diff -= step;
        diffq += step;
    }
    step >>= 1;
    if (diff >= step) {
        code |= 1U;
        diffq += step;
    }

    if ((code & 8U) != 0U) {
        adpcm_predictor -= diffq;
    } else {
        adpcm_predictor += diffq;
    }

    if (adpcm_predictor > 32767) {
        adpcm_predictor = 32767;
    } else if (adpcm_predictor < -32768) {
        adpcm_predictor = -32768;
    }

    adpcm_step_index += adpcm_index_table[code];
    if (adpcm_step_index < 0) {
        adpcm_step_index = 0;
    } else if (adpcm_step_index > 88) {
        adpcm_step_index = 88;
    }

    return (uint8_t)(code & 0x0FU);
}

/* Pack one 4-bit code; first sample -> low nibble, second -> high nibble. */
static void INMP441_APP_AdpcmPush(uint8_t code)
{
    if (adpcm_nibble_high == 0U) {
        adpcm_nibble_pending = code;
        adpcm_nibble_high = 1U;
    } else {
        if (inmp441_adpcm_len < INMP441_ADPCM_BUFFER_SIZE) {
            inmp441_adpcm_buffer[inmp441_adpcm_len++] =
                (uint8_t)(adpcm_nibble_pending | (code << 4));
        }
        adpcm_nibble_high = 0U;
    }
}

static void INMP441_APP_ProcessBlock(const uint32_t *buffer, uint16_t word_count)
{
    static int32_t rec_peak = 0;
    uint16_t index;
    int32_t sample;
    int32_t mag;

    inmp441_block_count++;

    if (inmp441_state != INMP441_STATE_RECORDING) {
        return;
    }

    if (inmp441_adpcm_len >= (INMP441_ADPCM_BUFFER_SIZE - 256U)) {
        return; /* buffer full: keep first 20s, ignore the rest until STOP */
    }

    /* 16kHz mono, 24->16 bit, ADPCM-encode straight into the SRAM buffer. */
    for (index = 0U; (index + 1U) < word_count; index += INMP441_FRAME_WORD_COUNT) {
        sample = INMP441_APP_GetSampleByChannel(&buffer[index], INMP441_USE_LEFT_CHANNEL) >> 8;

        mag = (sample < 0) ? -sample : sample;
        if (mag > rec_peak) {
            rec_peak = mag;
        }

        INMP441_APP_AdpcmPush(INMP441_APP_AdpcmEncodeSample((int16_t)sample));
    }

    /* Push peak to LVGL waveform every block (~32ms), normalised to 0–255. */
    {
        uint8_t peak_norm;
        int32_t p = rec_peak;
        rec_peak = 0;
        if (p > 32767) { p = 32767; }
        peak_norm = (uint8_t)((p * 255U) / 32767U);
        lvgl_demo_push_waveform(peak_norm);
    }

    /* Live mic level via UART1: ~1 Hz summary for debugging. */
    if ((inmp441_block_count % 32U) == 0U) {
        static int32_t dbg_peak = 0;
        my_printf(&huart1, "[mic] block=%lu\r\n", inmp441_block_count);
        dbg_peak = 0;
    }
}

/* ADPCM decoder (mirrors the encoder): replays one encoded byte (2 nibbles)
 * through the IMA step table to advance predictor and step_index. Used at
 * send time to recover the encoder state at each chunk boundary, so every
 * 64-byte frame can carry its own starting state — zero extra BSS. */
static void INMP441_APP_AdpcmReplayByte(uint8_t byte, int32_t *pred, int32_t *step)
{
    uint8_t n;

    for (n = 0U; n < 2U; n++)
    {
        uint8_t  code = (n == 0U) ? (byte & 0x0FU) : ((byte >> 4) & 0x0FU);
        int32_t  st = adpcm_step_table[*step];
        int32_t  diffq = st >> 3;

        if ((code & 4U) != 0U) { diffq += st; }
        st >>= 1;
        if ((code & 2U) != 0U) { diffq += st; }
        st >>= 1;
        if ((code & 1U) != 0U) { diffq += st; }

        if ((code & 8U) != 0U) {
            *pred -= diffq;
        } else {
            *pred += diffq;
        }

        if (*pred > 32767)       { *pred = 32767; }
        else if (*pred < -32768) { *pred = -32768; }

        *step += (int32_t)adpcm_index_table[code];
        if (*step < 0)      { *step = 0; }
        else if (*step > 88) { *step = 88; }
    }
}

static void INMP441_APP_ServiceSending(void)
{
    uint32_t               remaining;
    uint16_t               chunk_len;
    uint8_t                chunk[515];  /* 3-byte header + up to 512 bytes ADPCM */
    static int32_t         replay_pred = 0;
    static int32_t         replay_step = 0;
    static uint8_t         replay_init = 0U;

    if (inmp441_state != INMP441_STATE_SENDING) {
        return;
    }

    /* First call of this session: reset the replay decoder. */
    if (replay_init == 0U) {
        replay_pred = 0;
        replay_step = 0;
        replay_init = 1U;
    }

    if (inmp441_send_offset >= inmp441_adpcm_len) {
        CLOUD_APP_NotifyRecord(0U, inmp441_frame_count, inmp441_adpcm_len); /* REC:STOP */
        inmp441_state  = INMP441_STATE_IDLE;
        replay_init    = 0U;
        lvgl_demo_set_upload_progress(100U);
        my_printf(&huart1, "[rec] upload done, %lu frames, %lu bytes\r\n",
                  inmp441_frame_count, inmp441_adpcm_len);
        return;
    }

    if ((HAL_GetTick() - inmp441_last_send_tick) < INMP441_SEND_INTERVAL_MS) {
        return;
    }
    inmp441_last_send_tick = HAL_GetTick();

    remaining = inmp441_adpcm_len - inmp441_send_offset;
    chunk_len = (remaining > INMP441_SEND_CHUNK) ? (uint16_t)INMP441_SEND_CHUNK : (uint16_t)remaining;

    /* 3-byte state header: predictor LE + step_index. */
    chunk[0] = (uint8_t)(replay_pred & 0xFF);
    chunk[1] = (uint8_t)((replay_pred >> 8) & 0xFF);
    chunk[2] = (uint8_t)replay_step;

    /* Copy ADPCM payload while advancing the replay decoder for next chunk. */
    {
        uint16_t i;
        for (i = 0U; i < chunk_len; i++)
        {
            uint8_t b = inmp441_adpcm_buffer[inmp441_send_offset + i];
            chunk[3U + i] = b;
            INMP441_APP_AdpcmReplayByte(b, &replay_pred, &replay_step);
        }
    }

    if (CLOUD_APP_SendFrame(CLOUD_FRAME_TYPE_ADPCM, chunk, (uint16_t)(chunk_len + 3U)) != HAL_OK) {
        /* DTU buffer full / UART timeout — retry next poll cycle.
         * Do NOT advance offset, do NOT increment frame count. */
        return;
    }
    inmp441_send_offset += chunk_len;
    inmp441_frame_count++;

    if (inmp441_adpcm_len > 0U) {
        lvgl_demo_set_upload_progress((uint8_t)((inmp441_send_offset * 100U) / inmp441_adpcm_len));
    }
}

HAL_StatusTypeDef INMP441_APP_Init(void)
{
    HAL_StatusTypeDef status;

    inmp441_half_ready = 0U;
    inmp441_full_ready = 0U;
    inmp441_error_flag = 0U;
    inmp441_error_code = 0U;
    inmp441_block_count = 0U;
    inmp441_state = INMP441_STATE_IDLE;

    status = HAL_I2S_Receive_DMA(&hi2s1, (uint16_t *)inmp441_dma_buffer, INMP441_DMA_WORD_COUNT);

    if (status == HAL_OK) {
        inmp441_started = 1U;
        my_printf(&huart1, "INMP441 I2S1 DMA start ok\r\n");
    } else {
        inmp441_started = 0U;
        my_printf(&huart1, "INMP441 I2S1 DMA start failed: %d\r\n", status);
    }

    return status;
}

void INMP441_APP_StartRecording(void)
{
    INMP441_APP_AdpcmReset();
    inmp441_send_offset = 0U;
    inmp441_frame_count = 0U;
    inmp441_state = INMP441_STATE_RECORDING;
    CLOUD_APP_NotifyRecord(1U, 0U, 0U); /* REC:START — tell server immediately */
}

void INMP441_APP_StopRecording(void)
{
    if (inmp441_state != INMP441_STATE_RECORDING) {
        return;
    }

    /* Flush a dangling nibble so the last sample is not lost. */
    if (adpcm_nibble_high != 0U) {
        INMP441_APP_AdpcmPush(0U);
    }

    inmp441_send_offset = 0U;
    inmp441_last_send_tick = 0U;
    inmp441_state = INMP441_STATE_SENDING;

    my_printf(&huart1, "[rec] stop: %lu ADPCM bytes (%lus audio), uploading @~2KB/s\r\n",
              inmp441_adpcm_len, inmp441_adpcm_len / 8000U);
}

uint8_t INMP441_APP_IsBusy(void)
{
    return (inmp441_state != INMP441_STATE_IDLE) ? 1U : 0U;
}

void INMP441_APP_Poll(void)
{
    if (inmp441_started == 0U) {
        return;
    }

    if (inmp441_error_flag != 0U) {
        inmp441_error_flag = 0U;
        my_printf(&huart1, "INMP441 error: 0x%08lX\r\n", inmp441_error_code);
    }

    if (inmp441_half_ready != 0U) {
        inmp441_half_ready = 0U;
        INMP441_APP_ProcessBlock(&inmp441_dma_buffer[0], INMP441_BLOCK_WORD_COUNT);
    }

    if (inmp441_full_ready != 0U) {
        inmp441_full_ready = 0U;
        INMP441_APP_ProcessBlock(&inmp441_dma_buffer[INMP441_BLOCK_WORD_COUNT], INMP441_BLOCK_WORD_COUNT);
    }

    INMP441_APP_ServiceSending();
}

void HAL_I2S_RxHalfCpltCallback(I2S_HandleTypeDef *hi2s)
{
    if (hi2s == &hi2s1) {
        inmp441_half_ready = 1U;
    }
}

void HAL_I2S_RxCpltCallback(I2S_HandleTypeDef *hi2s)
{
    if (hi2s == &hi2s1) {
        inmp441_full_ready = 1U;
    }
}

void HAL_I2S_ErrorCallback(I2S_HandleTypeDef *hi2s)
{
    if (hi2s == &hi2s1) {
        inmp441_error_code = hi2s->ErrorCode;
        inmp441_error_flag = 1U;
    }
}
