#include "RTC_app.h"

#include <stdio.h>

#include "FreeRTOS.h"
#include "task.h"
#include "rtc.h"
#include "lvgl_demo.h"

#define RTC_APP_BACKUP_MAGIC                 0x52544342UL
#define RTC_APP_BACKUP_REGISTER              RTC_BKP_DR0

static uint8_t rtc_app_last_second = 0xFFU;

static void RTC_APP_FormatTime(const RTC_TimeTypeDef *time, char *buffer, uint32_t size);
static void RTC_APP_FormatDate(const RTC_DateTypeDef *date, char *buffer, uint32_t size);
static uint8_t RTC_APP_IsSchedulerRunning(void);

HAL_StatusTypeDef RTC_APP_Init(void)
{
    rtc_app_last_second = 0xFFU;

    if (RTC_APP_IsSchedulerRunning() == 0U) {
        return HAL_OK;
    }

    return RTC_APP_UpdateTerminalUi();
}

void RTC_APP_Poll(void)
{
    RTC_TimeTypeDef time = {0};
    RTC_DateTypeDef date = {0};

    if (RTC_APP_GetDateTime(&date, &time, RTC_FORMAT_BIN) != HAL_OK) {
        return;
    }

    if (time.Seconds == rtc_app_last_second) {
        return;
    }

    rtc_app_last_second = time.Seconds;
    (void)RTC_APP_UpdateTerminalUi();
}

HAL_StatusTypeDef RTC_APP_SetDateTime(const RTC_DateTypeDef *date, const RTC_TimeTypeDef *time, uint32_t format)
{
    if ((date == NULL) || (time == NULL)) {
        return HAL_ERROR;
    }

    if (HAL_RTC_SetTime(&hrtc, (RTC_TimeTypeDef *)time, format) != HAL_OK) {
        return HAL_ERROR;
    }

    if (HAL_RTC_SetDate(&hrtc, (RTC_DateTypeDef *)date, format) != HAL_OK) {
        return HAL_ERROR;
    }

    HAL_RTCEx_BKUPWrite(&hrtc, RTC_APP_BACKUP_REGISTER, RTC_APP_BACKUP_MAGIC);

    return HAL_OK;
}

HAL_StatusTypeDef RTC_APP_GetDateTime(RTC_DateTypeDef *date, RTC_TimeTypeDef *time, uint32_t format)
{
    if ((date == NULL) || (time == NULL)) {
        return HAL_ERROR;
    }

    if (HAL_RTC_GetTime(&hrtc, time, format) != HAL_OK) {
        return HAL_ERROR;
    }

    if (HAL_RTC_GetDate(&hrtc, date, format) != HAL_OK) {
        return HAL_ERROR;
    }

    return HAL_OK;
}

HAL_StatusTypeDef RTC_APP_GetTimeString(char *buffer, uint32_t size)
{
    RTC_TimeTypeDef time = {0};
    RTC_DateTypeDef date = {0};

    if ((buffer == NULL) || (size == 0U)) {
        return HAL_ERROR;
    }

    if (RTC_APP_GetDateTime(&date, &time, RTC_FORMAT_BIN) != HAL_OK) {
        buffer[0] = '\0';
        return HAL_ERROR;
    }

    RTC_APP_FormatTime(&time, buffer, size);

    return HAL_OK;
}

HAL_StatusTypeDef RTC_APP_GetDateString(char *buffer, uint32_t size)
{
    RTC_TimeTypeDef time = {0};
    RTC_DateTypeDef date = {0};

    if ((buffer == NULL) || (size == 0U)) {
        return HAL_ERROR;
    }

    if (RTC_APP_GetDateTime(&date, &time, RTC_FORMAT_BIN) != HAL_OK) {
        buffer[0] = '\0';
        return HAL_ERROR;
    }

    RTC_APP_FormatDate(&date, buffer, size);

    return HAL_OK;
}

HAL_StatusTypeDef RTC_APP_UpdateTerminalUi(void)
{
    char time_buffer[16];
    char date_buffer[16];

    if (RTC_APP_IsSchedulerRunning() == 0U) {
        return HAL_OK;
    }

    if (RTC_APP_GetTimeString(time_buffer, sizeof(time_buffer)) != HAL_OK) {
        return HAL_ERROR;
    }

    if (RTC_APP_GetDateString(date_buffer, sizeof(date_buffer)) != HAL_OK) {
        return HAL_ERROR;
    }

    lvgl_demo_set_terminal_time(time_buffer);
    lvgl_demo_set_terminal_date(date_buffer);

    return HAL_OK;
}

static void RTC_APP_FormatTime(const RTC_TimeTypeDef *time, char *buffer, uint32_t size)
{
    (void)snprintf(buffer, size, "%02u:%02u:%02u",
                   (unsigned int)time->Hours,
                   (unsigned int)time->Minutes,
                   (unsigned int)time->Seconds);
}

static void RTC_APP_FormatDate(const RTC_DateTypeDef *date, char *buffer, uint32_t size)
{
    (void)snprintf(buffer, size, "20%02u-%02u-%02u",
                   (unsigned int)date->Year,
                   (unsigned int)date->Month,
                   (unsigned int)date->Date);
}

static uint8_t RTC_APP_IsSchedulerRunning(void)
{
    return (xTaskGetSchedulerState() != taskSCHEDULER_NOT_STARTED) ? 1U : 0U;
}
