#ifndef __BSP_DHT11_H__
#define __BSP_DHT11_H__

#include "main.h"
#include <stdbool.h>

/* 根据实际接线修改 */
#define DHT11_GPIOx       GPIOB
#define DHT11_PIN         GPIO_PIN_13

#define DHT11_DATA_IN()   HAL_GPIO_ReadPin(DHT11_GPIOx, DHT11_PIN)
#define SET_DHT11_DATA()  HAL_GPIO_WritePin(DHT11_GPIOx, DHT11_PIN, GPIO_PIN_SET)
#define CLR_DHT11_DATA()  HAL_GPIO_WritePin(DHT11_GPIOx, DHT11_PIN, GPIO_PIN_RESET)

void bsp_dht11_init(void);
bool bsp_dht11_read(float *temp, float *hum);

#endif
