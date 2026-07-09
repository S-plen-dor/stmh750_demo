#ifndef __RTC_APP_H__
#define __RTC_APP_H__

#ifdef __cplusplus
extern "C" {
#endif

#include "main.h"

HAL_StatusTypeDef RTC_APP_Init(void);
void RTC_APP_Poll(void);
HAL_StatusTypeDef RTC_APP_SetDateTime(const RTC_DateTypeDef *date, const RTC_TimeTypeDef *time, uint32_t format);
HAL_StatusTypeDef RTC_APP_GetDateTime(RTC_DateTypeDef *date, RTC_TimeTypeDef *time, uint32_t format);
HAL_StatusTypeDef RTC_APP_GetTimeString(char *buffer, uint32_t size);
HAL_StatusTypeDef RTC_APP_GetDateString(char *buffer, uint32_t size);
HAL_StatusTypeDef RTC_APP_UpdateTerminalUi(void);

#ifdef __cplusplus
}
#endif

#endif /* __RTC_APP_H__ */
