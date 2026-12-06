import requests
from requests.auth import HTTPBasicAuth

import utils
from data.game_config import GameConfig

# Введите свои учетные данные No-IP
# username = '*'
# password = '*'
# hostname = '*'  # Например, example.ddns.net

info_post = None


def get_public_ip():
    response = requests.get('https://api.ipify.org')
    return response.text


def update_noip_dns(public_ip):
    username = GameConfig.app('dns_noip_username')
    password = GameConfig.app('dns_noip_password')
    hostname = GameConfig.app('host_name')
    url = f'https://dynupdate.no-ip.com/nic/update?hostname={hostname}&myip={public_ip}'
    response = requests.get(url, auth=HTTPBasicAuth(username, password))

    if response.status_code == 200:
        message = f'DNS record updated successfully. Response: {response.text}'
        print(message)
        if callable(info_post):
            info_post(message)
    else:
        message = f'Failed to update DNS record. Status Code: {response.status_code}. Response: {response.text}'
        utils.log_error(f".update_noip_dns error: message <{message}>")
        if callable(info_post):
            info_post(message)


if __name__ == '__main__':
    update_noip_dns(get_public_ip())
