import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_API_BASE_URL, pickApiBaseUrl } from '../src/lib/config';

test('环境变量优先于 app.json', () => {
  assert.equal(
    pickApiBaseUrl(['https://env.example.com/material-api', 'https://extra.example.com']),
    'https://env.example.com/material-api',
  );
});

test('跳过空值与非法协议', () => {
  assert.equal(
    pickApiBaseUrl(['', '  ', 'ftp://files.example.com', 'https://ok.example.com']),
    'https://ok.example.com',
  );
});

test('去掉末尾斜杠，避免拼出双斜杠路径', () => {
  assert.equal(pickApiBaseUrl(['https://api.example.com/material-api///']), 'https://api.example.com/material-api');
});

test('全部缺失时回落到模拟器宿主机地址', () => {
  assert.equal(pickApiBaseUrl([undefined, '']), DEFAULT_API_BASE_URL);
  assert.equal(pickApiBaseUrl([]), DEFAULT_API_BASE_URL);
});