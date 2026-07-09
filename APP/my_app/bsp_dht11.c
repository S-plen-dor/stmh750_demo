#include "bsp_dht11.h"
#include "delay.h"
#include "FreeRTOS.h"
#include "task.h"

static void dht11_mode_output(void)
{
	GPIO_InitTypeDef gpio = {0};
	gpio.Pin   = DHT11_PIN;
	gpio.Mode  = GPIO_MODE_OUTPUT_PP;
	gpio.Pull  = GPIO_NOPULL;
	gpio.Speed = GPIO_SPEED_FREQ_LOW;
	HAL_GPIO_Init(DHT11_GPIOx, &gpio);
}

static void dht11_mode_input(void)
{
	GPIO_InitTypeDef gpio = {0};
	gpio.Pin   = DHT11_PIN;
	gpio.Mode  = GPIO_MODE_INPUT;
	gpio.Pull  = GPIO_PULLUP;
	gpio.Speed = GPIO_SPEED_FREQ_LOW;
	HAL_GPIO_Init(DHT11_GPIOx, &gpio);
}

static uint8_t dht11_read_byte(void)
{
	uint8_t i, byte = 0;
	uint8_t retry;

	for (i = 0; i < 8; i++)
	{
		byte <<= 1;

		retry = 0;
		while (DHT11_DATA_IN() == GPIO_PIN_SET && retry < 100)
		{
			retry++;
			delay_us(1);
		}

		retry = 0;
		while (DHT11_DATA_IN() == GPIO_PIN_RESET && retry < 100)
		{
			retry++;
			delay_us(1);
		}

		delay_us(40);
		if (DHT11_DATA_IN() == GPIO_PIN_SET)
			byte |= 1;
	}
	return byte;
}

bool bsp_dht11_read(float *temp, float *hum)
{
	uint8_t hum_int, hum_dec, temp_int, temp_dec, check;
	uint8_t retry = 0;
	bool ret = false;

	/* 主机拉低 20ms 启动 */
	dht11_mode_output();
	CLR_DHT11_DATA();
	delay_ms(20);
	SET_DHT11_DATA();
	delay_us(35);

	/* 切输入，等应答 */
	dht11_mode_input();

	/* DHT11 时序对延时精度敏感，关调度防止被打断 */
	taskENTER_CRITICAL();

	do {
		/* 等低电平应答 */
		while (DHT11_DATA_IN() && retry < 100)
		{
			retry++;
			delay_us(1);
		}
		if (retry >= 100) break;

		/* 等低电平结束 */
		retry = 0;
		while (!DHT11_DATA_IN() && retry < 100)
		{
			retry++;
			delay_us(1);
		}
		if (retry >= 100) break;

		/* 读 5 字节 */
		hum_int  = dht11_read_byte();
		hum_dec  = dht11_read_byte();
		temp_int = dht11_read_byte();
		temp_dec = dht11_read_byte();
		check    = dht11_read_byte();

		if (check == (uint8_t)(hum_int + hum_dec + temp_int + temp_dec))
		{
			*temp = temp_int + temp_dec / 10.0f;
			*hum  = hum_int  + hum_dec  / 10.0f;
			ret = true;
		}
	} while (0);

	taskEXIT_CRITICAL();
	return ret;
}

void bsp_dht11_init(void)
{
	dht11_mode_output();
	SET_DHT11_DATA();
}
