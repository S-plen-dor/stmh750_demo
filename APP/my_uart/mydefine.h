#ifndef MYDEFINE_H
#define MYDEFINE_H

#include "stdio.h"
#include "math.h"
#include "stdlib.h"
#include "string.h"
#include "stdarg.h"
#include "stdbool.h"


#include "main.h"
#include "cmsis_os.h"
#include "dma.h"
#include "usart.h"
#include "gpio.h"
#include "fmc.h"
#include "i2s.h"


/*my_app_include*/
#include "uart_app.h"
#include "ringbuffer.h"
#include "bsp_dht11.h"


extern uint8_t uart1_data_buf[BUF_SIZE];
extern uint8_t uart2_data_buf[BUF_SIZE];
#endif
