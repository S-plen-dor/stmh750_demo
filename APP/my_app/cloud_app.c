#include "cloud_app.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "FreeRTOS.h"
#include "semphr.h"

#include "RTC_app.h"
#include "bsp_dht11.h"
#include "lvgl_demo.h"
#include "INMP441_app.h"
#include "uart_app.h"
#include "usart.h"

/* 2048: MINUTES (LLM meeting summary) arrives as one long text line. */
#define CLOUD_RX_LINE_SIZE          2048U
#define CLOUD_SENSOR_PERIOD_MS      5000U
#define CLOUD_HELLO_PERIOD_MS       10000U
#define CLOUD_DEFAULT_PM25          0

#define CLOUD_SCHED_MAX             8U
#define CLOUD_SCHED_TEXT_LEN        48U

typedef struct
{
    char date[11];                      /* "2026-07-06" */
    char hhmm[6];                       /* "09:30" */
    char text[CLOUD_SCHED_TEXT_LEN];
    uint8_t fired;
} cloud_sched_item_t;

typedef struct
{
    uint32_t last_publish_tick;
    uint32_t last_sensor_tick;
    uint32_t last_hello_tick;
    float last_temp;
    float last_hum;
    uint8_t has_sensor_sample;
    uint8_t link_alive;
    char rx_line[CLOUD_RX_LINE_SIZE];
    uint16_t rx_length;
} cloud_app_ctx_t;

static SemaphoreHandle_t g_cloud_tx_mutex = NULL;

static cloud_sched_item_t g_sched_items[CLOUD_SCHED_MAX];
static uint8_t g_sched_count = 0U;

static cloud_app_ctx_t g_cloud_ctx = {
    0U,
    0U,
    0.0f,
    0.0f,
    0U,
    0U,
    {0},
    0U
};

static void CLOUD_APP_PollUart(void);
static void CLOUD_APP_DrainUart(void);
static void CLOUD_APP_HandleLine(const char *line);
static void CLOUD_APP_HandleWeather(const char *payload);
static void CLOUD_APP_HandleTime(const char *payload);
static void CLOUD_APP_HandleMessage(const char *payload);
static void CLOUD_APP_HandleAlarm(const char *payload);
static void CLOUD_APP_HandleAsr(const char *payload);
static void CLOUD_APP_HandleMinutes(const char *payload);
static void CLOUD_APP_HandleSchedule(const char *payload);
static void CLOUD_APP_HandleHelloAck(const char *payload);
static void CLOUD_APP_SendTextFrame(const char *text);
static void CLOUD_APP_UpdateScheduleUi(void);
static void CLOUD_APP_CheckSchedule(void);
static void CLOUD_APP_SendHello(void);
static void CLOUD_APP_PublishSensor(void);
static void CLOUD_APP_UpdateSensorCache(void);
static uint8_t CLOUD_APP_ParseDateTime(const char *payload, RTC_DateTypeDef *date, RTC_TimeTypeDef *time);
static uint8_t CLOUD_APP_ComputeWeekday(uint16_t year, uint8_t month, uint8_t day);
static void CLOUD_APP_FormatWeather(const char *payload, char *buffer, uint32_t size);

void CLOUD_APP_Init(void)
{
    g_cloud_ctx.last_publish_tick = HAL_GetTick();
    g_cloud_ctx.last_sensor_tick = 0U;
    g_cloud_ctx.last_hello_tick = 0U;
    g_cloud_ctx.last_temp = 0.0f;
    g_cloud_ctx.last_hum = 0.0f;
    g_cloud_ctx.has_sensor_sample = 0U;
    g_cloud_ctx.link_alive = 0U;
    g_cloud_ctx.rx_length = 0U;
    g_cloud_ctx.rx_line[0] = '\0';

    bsp_dht11_init();
    uart_flush(&huart2);
}

HAL_StatusTypeDef CLOUD_APP_SendFrame(uint8_t type, const uint8_t *payload, uint16_t length)
{
    static uint8_t frame[CLOUD_FRAME_MAX_PAYLOAD + 6U];
    HAL_StatusTypeDef status;
    uint8_t checksum;
    uint16_t i;

    if ((payload == NULL) || (length == 0U) || (length > CLOUD_FRAME_MAX_PAYLOAD))
    {
        return HAL_ERROR;
    }

    if (g_cloud_tx_mutex != NULL)
    {
        (void)xSemaphoreTake(g_cloud_tx_mutex, portMAX_DELAY);
    }

    frame[0] = 0xAAU;
    frame[1] = 0x55U;
    frame[2] = type;
    frame[3] = (uint8_t)(length & 0xFFU);
    frame[4] = (uint8_t)(length >> 8);

    checksum = frame[2] ^ frame[3] ^ frame[4];
    for (i = 0U; i < length; i++)
    {
        frame[5U + i] = payload[i];
        checksum ^= payload[i];
    }
    frame[5U + length] = checksum;

    status = uart_send(&huart2, frame, (uint16_t)(length + 6U));

    if (g_cloud_tx_mutex != NULL)
    {
        (void)xSemaphoreGive(g_cloud_tx_mutex);
    }

    return status;
}

void CLOUD_APP_NotifyRecord(uint8_t start, uint32_t frames, uint32_t bytes)
{
    if (start != 0U)
    {
        CLOUD_APP_SendTextFrame("REC:START");
    }
    else
    {
        char buf[64];
        (void)snprintf(buf, sizeof(buf), "REC:STOP:%lu:%lu", frames, bytes);
        CLOUD_APP_SendTextFrame(buf);
    }
}

static void CLOUD_APP_SendTextFrame(const char *text)
{
    if (text != NULL)
    {
        (void)CLOUD_APP_SendFrame(CLOUD_FRAME_TYPE_TEXT, (const uint8_t *)text, (uint16_t)strlen(text));
    }
}

void CLOUD_APP_Poll(void)
{
    /* Created here, not in CLOUD_APP_Init: FreeRTOS critical sections poison
     * uxCriticalNesting (0xaaaaaaaa until the scheduler starts) and leave
     * interrupts masked, freezing the HAL tick before lcd_init's delays. */
    if (g_cloud_tx_mutex == NULL)
    {
        g_cloud_tx_mutex = xSemaphoreCreateMutex();
    }

    /* While recording or uploading audio, pause all other data interaction
     * to keep the thin 4G tunnel dedicated to audio frames. UART2 RX is
     * drained to prevent ring-buffer overflow, but incoming commands are
     * not processed and nothing is mirrored to the web-log console. */
    if (INMP441_APP_IsBusy() != 0U)
    {
        CLOUD_APP_DrainUart();
        return;
    }

    CLOUD_APP_PollUart();
    CLOUD_APP_CheckSchedule();

    if ((HAL_GetTick() - g_cloud_ctx.last_publish_tick) >= CLOUD_SENSOR_PERIOD_MS)
    {
        g_cloud_ctx.last_publish_tick = HAL_GetTick();
        CLOUD_APP_PublishSensor();
    }

    if ((HAL_GetTick() - g_cloud_ctx.last_hello_tick) >= CLOUD_HELLO_PERIOD_MS)
    {
        g_cloud_ctx.last_hello_tick = HAL_GetTick();
        CLOUD_APP_SendHello();
    }
}

/* Drain UART2 RX ring-buffer without processing or mirroring.
 * Called during audio recording/upload to prevent buffer overflow while
 * keeping the web-log console and downlink handler quiet. */
static void CLOUD_APP_DrainUart(void)
{
    uint8_t drain_buf[64];
    uint16_t len;

    len = uart_read(&huart2, drain_buf, (uint16_t)sizeof(drain_buf));
    (void)len;
}

static void CLOUD_APP_PollUart(void)
{
    uint8_t buffer[64];
    uint16_t read_len;
    uint16_t i;

    read_len = uart_read(&huart2, buffer, (uint16_t)sizeof(buffer));

    if (read_len > 0U)
    {
        /* Mirror raw UART2 data to UART1 for transparent link debugging. */
        (void)uart_send(&huart1, buffer, read_len);
    }

    for (i = 0U; i < read_len; i++)
    {
        const uint8_t ch = buffer[i];

        if (ch == '\r')
        {
            continue;
        }

        if (ch == '\n')
        {
            g_cloud_ctx.rx_line[g_cloud_ctx.rx_length] = '\0';

            if (g_cloud_ctx.rx_length > 0U)
            {
                CLOUD_APP_HandleLine(g_cloud_ctx.rx_line);
            }

            g_cloud_ctx.rx_length = 0U;
            continue;
        }

        if (g_cloud_ctx.rx_length < (CLOUD_RX_LINE_SIZE - 1U))
        {
            g_cloud_ctx.rx_line[g_cloud_ctx.rx_length++] = (char)ch;
        }
        else
        {
            g_cloud_ctx.rx_length = 0U;
        }
    }
}

static void CLOUD_APP_HandleLine(const char *line)
{
    const char *payload;
    const char *separator;

    if ((line == NULL) || (line[0] == '\0'))
    {
        return;
    }

    separator = strchr(line, ':');
    if (separator == NULL)
    {
        return;
    }

    payload = separator + 1;

    if (strncmp(line, "WEATHER:", 8) == 0)
    {
        CLOUD_APP_HandleWeather(payload);
        return;
    }

    if (strncmp(line, "TIME:", 5) == 0)
    {
        CLOUD_APP_HandleTime(payload);
        return;
    }

    if (strncmp(line, "MSG:", 4) == 0)
    {
        CLOUD_APP_HandleMessage(payload);
        return;
    }

    if (strncmp(line, "ALARM:", 6) == 0)
    {
        CLOUD_APP_HandleAlarm(payload);
        return;
    }

    if (strncmp(line, "ASR:", 4) == 0)
    {
        CLOUD_APP_HandleAsr(payload);
        return;
    }

    if (strncmp(line, "MINUTES:", 8) == 0)
    {
        CLOUD_APP_HandleMinutes(payload);
        return;
    }

    if (strncmp(line, "SCHED:", 6) == 0)
    {
        CLOUD_APP_HandleSchedule(payload);
        return;
    }

    if (strncmp(line, "HELLO_ACK:", 10) == 0)
    {
        CLOUD_APP_HandleHelloAck(payload);
        return;
    }
}

static void CLOUD_APP_HandleWeather(const char *payload)
{
    char weather_text[64];

    CLOUD_APP_FormatWeather(payload, weather_text, sizeof(weather_text));
    lvgl_demo_set_terminal_weather(weather_text);
}

static void CLOUD_APP_HandleTime(const char *payload)
{
    RTC_DateTypeDef date = {0};
    RTC_TimeTypeDef time = {0};

    if (CLOUD_APP_ParseDateTime(payload, &date, &time) == 0U)
    {
        return;
    }

    if (RTC_APP_SetDateTime(&date, &time, RTC_FORMAT_BIN) == HAL_OK)
    {
        g_cloud_ctx.link_alive = 1U;
        (void)RTC_APP_UpdateTerminalUi();
    }
}

static void CLOUD_APP_HandleMessage(const char *payload)
{
    (void)payload;
}

static void CLOUD_APP_HandleAlarm(const char *payload)
{
    (void)payload;
}

static void CLOUD_APP_HandleAsr(const char *payload)
{
    g_cloud_ctx.link_alive = 1U;
    lvgl_demo_set_asr_text(payload);
}

static void CLOUD_APP_HandleMinutes(const char *payload)
{
    /* Payload is one long line with "\n" escaped as the two chars '\' 'n'. */
    static char minutes_buffer[CLOUD_RX_LINE_SIZE];
    uint32_t in = 0U;
    uint32_t out = 0U;

    while ((payload[in] != '\0') && (out < (sizeof(minutes_buffer) - 1U)))
    {
        if ((payload[in] == '\\') && (payload[in + 1U] == 'n'))
        {
            minutes_buffer[out++] = '\n';
            in += 2U;
        }
        else
        {
            minutes_buffer[out++] = payload[in++];
        }
    }
    minutes_buffer[out] = '\0';

    g_cloud_ctx.link_alive = 1U;
    lvgl_demo_set_minutes(minutes_buffer);
}

static void CLOUD_APP_HandleSchedule(const char *payload)
{
    /* "CLR" or "ADD:2026-07-06|09:30|meeting text" */
    char work[96];
    char *date;
    char *hhmm;
    char *text;
    cloud_sched_item_t *item;

    if (strcmp(payload, "CLR") == 0)
    {
        g_sched_count = 0U;
        CLOUD_APP_UpdateScheduleUi();
        return;
    }

    if (strncmp(payload, "ADD:", 4) != 0)
    {
        return;
    }

    (void)snprintf(work, sizeof(work), "%s", payload + 4);

    date = strtok(work, "|");
    hhmm = strtok(NULL, "|");
    text = strtok(NULL, "|");

    if ((date == NULL) || (hhmm == NULL) || (text == NULL)
        || (g_sched_count >= CLOUD_SCHED_MAX))
    {
        return;
    }

    item = &g_sched_items[g_sched_count];
    (void)snprintf(item->date, sizeof(item->date), "%s", date);
    (void)snprintf(item->hhmm, sizeof(item->hhmm), "%s", hhmm);
    (void)snprintf(item->text, sizeof(item->text), "%s", text);
    item->fired = 0U;
    g_sched_count++;

    CLOUD_APP_UpdateScheduleUi();
}

static void CLOUD_APP_UpdateScheduleUi(void)
{
    char buffer[192];
    uint32_t used = 0U;
    uint8_t i;
    int written;

    buffer[0] = '\0';

    for (i = 0U; (i < g_sched_count) && (used < (sizeof(buffer) - 1U)); i++)
    {
        /* "07-06 09:30 text" — skip the year for the small card. */
        written = snprintf(&buffer[used],
                           sizeof(buffer) - used,
                           "%s%s %s %s",
                           (i > 0U) ? "\n" : "",
                           &g_sched_items[i].date[5],
                           g_sched_items[i].hhmm,
                           g_sched_items[i].text);

        if (written <= 0)
        {
            break;
        }

        used += (uint32_t)written;
    }

    lvgl_demo_set_schedule_text(buffer);
}

static void CLOUD_APP_CheckSchedule(void)
{
    static uint8_t last_minute = 0xFFU;
    RTC_DateTypeDef date = {0};
    RTC_TimeTypeDef time = {0};
    char now_date[11];
    char now_hhmm[6];
    uint8_t i;

    if (RTC_APP_GetDateTime(&date, &time, RTC_FORMAT_BIN) != HAL_OK)
    {
        return;
    }

    if (time.Minutes == last_minute)
    {
        return;
    }
    last_minute = time.Minutes;

    (void)snprintf(now_date, sizeof(now_date), "20%02u-%02u-%02u",
                   (unsigned int)date.Year, (unsigned int)date.Month, (unsigned int)date.Date);
    (void)snprintf(now_hhmm, sizeof(now_hhmm), "%02u:%02u",
                   (unsigned int)time.Hours, (unsigned int)time.Minutes);

    for (i = 0U; i < g_sched_count; i++)
    {
        if ((g_sched_items[i].fired == 0U)
            && (strcmp(g_sched_items[i].date, now_date) == 0)
            && (strcmp(g_sched_items[i].hhmm, now_hhmm) == 0))
        {
            g_sched_items[i].fired = 1U;
            lvgl_demo_show_reminder(g_sched_items[i].text);
        }
    }
}

static void CLOUD_APP_HandleHelloAck(const char *payload)
{
    g_cloud_ctx.link_alive = 1U;
    (void)payload;
}

static void CLOUD_APP_SendHello(void)
{
    CLOUD_APP_SendTextFrame("HELLO:H750");
}

static void CLOUD_APP_PublishSensor(void)
{
    char tx_buffer[96];
    int temp10;
    int hum10;

    CLOUD_APP_UpdateSensorCache();

    temp10 = (int)(g_cloud_ctx.last_temp * 10.0f + ((g_cloud_ctx.last_temp >= 0.0f) ? 0.5f : -0.5f));
    hum10 = (int)(g_cloud_ctx.last_hum * 10.0f + ((g_cloud_ctx.last_hum >= 0.0f) ? 0.5f : -0.5f));

    (void)snprintf(tx_buffer,
                   sizeof(tx_buffer),
                   "{\"type\":\"sensor\",\"temp\":%d.%d,\"hum\":%d.%d,\"pm25\":%d}",
                   temp10 / 10,
                   abs(temp10 % 10),
                   hum10 / 10,
                   abs(hum10 % 10),
                   CLOUD_DEFAULT_PM25);

    CLOUD_APP_SendTextFrame(tx_buffer);
}

static void CLOUD_APP_UpdateSensorCache(void)
{
    float temp;
    float hum;

    if ((HAL_GetTick() - g_cloud_ctx.last_sensor_tick) < 1000U)
    {
        return;
    }

    g_cloud_ctx.last_sensor_tick = HAL_GetTick();

    if (bsp_dht11_read(&temp, &hum) != false)
    {
        g_cloud_ctx.last_temp = temp;
        g_cloud_ctx.last_hum = hum;
        g_cloud_ctx.has_sensor_sample = 1U;
        return;
    }

    if (g_cloud_ctx.has_sensor_sample == 0U)
    {
        g_cloud_ctx.last_temp = 0.0f;
        g_cloud_ctx.last_hum = 0.0f;
    }
}

static uint8_t CLOUD_APP_ParseDateTime(const char *payload, RTC_DateTypeDef *date, RTC_TimeTypeDef *time)
{
    int year;
    int month;
    int day;
    int hour;
    int minute;
    int second;

    if ((payload == NULL) || (date == NULL) || (time == NULL))
    {
        return 0U;
    }

    if (sscanf(payload, "%d-%d-%d-%d-%d-%d", &year, &month, &day, &hour, &minute, &second) != 6)
    {
        return 0U;
    }

    if ((year < 2000) || (year > 2099)
        || (month < 1) || (month > 12)
        || (day < 1) || (day > 31)
        || (hour < 0) || (hour > 23)
        || (minute < 0) || (minute > 59)
        || (second < 0) || (second > 59))
    {
        return 0U;
    }

    date->Year = (uint8_t)(year % 100);
    date->Month = (uint8_t)month;
    date->Date = (uint8_t)day;
    date->WeekDay = CLOUD_APP_ComputeWeekday((uint16_t)year, (uint8_t)month, (uint8_t)day);

    time->Hours = (uint8_t)hour;
    time->Minutes = (uint8_t)minute;
    time->Seconds = (uint8_t)second;
    time->SubSeconds = 0U;
    time->DayLightSaving = RTC_DAYLIGHTSAVING_NONE;
    time->StoreOperation = RTC_STOREOPERATION_RESET;

    return 1U;
}

static uint8_t CLOUD_APP_ComputeWeekday(uint16_t year, uint8_t month, uint8_t day)
{
    static const uint8_t offset_table[12] = {0U, 3U, 2U, 5U, 0U, 3U, 5U, 1U, 4U, 6U, 2U, 4U};
    uint16_t local_year = year;
    uint8_t weekday;

    if (month < 3U)
    {
        local_year--;
    }

    weekday = (uint8_t)((local_year + local_year / 4U - local_year / 100U + local_year / 400U + offset_table[month - 1U] + day) % 7U);

    if (weekday == 0U)
    {
        return RTC_WEEKDAY_SUNDAY;
    }

    return weekday;
}

static void CLOUD_APP_FormatWeather(const char *payload, char *buffer, uint32_t size)
{
    char weather_copy[96];
    char *parts[6] = {0};
    uint32_t index = 0U;
    char *token;
    const char *weather_desc = NULL;
    const char *weather_temp = NULL;

    if ((payload == NULL) || (buffer == NULL) || (size == 0U))
    {
        return;
    }

    (void)snprintf(weather_copy, sizeof(weather_copy), "%s", payload);

    token = strtok(weather_copy, "|");
    while ((token != NULL) && (index < (sizeof(parts) / sizeof(parts[0]))))
    {
        parts[index++] = token;
        token = strtok(NULL, "|");
    }

    if (index > 1U)
    {
        weather_desc = parts[1];
    }

    if (index > 2U)
    {
        weather_temp = parts[2];
    }

    if ((weather_desc != NULL) && (weather_temp != NULL))
    {
        (void)snprintf(buffer, size, "%s %sC", weather_desc, weather_temp);
        return;
    }

    (void)snprintf(buffer, size, "%s", payload);
}
