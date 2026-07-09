#ifndef UART_APP_H
#define UART_APP_H

#define BUF_SIZE 				256

#include "mydefine.h"

int my_printf(UART_HandleTypeDef *huart, const char *format, ...);
void uart_app_init(void);
HAL_StatusTypeDef uart_send(UART_HandleTypeDef *huart, const uint8_t *data, uint16_t len);
HAL_StatusTypeDef uart_send_string(UART_HandleTypeDef *huart, const char *str);
uint16_t uart_available(UART_HandleTypeDef *huart);
uint16_t uart_read(UART_HandleTypeDef *huart, uint8_t *data, uint16_t len);
void uart_flush(UART_HandleTypeDef *huart);
void uart1_task(void);
void uart2_task(void);

#endif
