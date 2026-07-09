#ifndef __INMP441_APP_H__
#define __INMP441_APP_H__

#ifdef __cplusplus
extern "C" {
#endif

#include "main.h"

HAL_StatusTypeDef INMP441_APP_Init(void);
void INMP441_APP_Poll(void);
void INMP441_APP_StartRecording(void);
void INMP441_APP_StopRecording(void);
uint8_t INMP441_APP_IsBusy(void);

#ifdef __cplusplus
}
#endif

#endif /* __INMP441_APP_H__ */
