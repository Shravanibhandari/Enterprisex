from fastapi.testclient import TestClient
from main import app
client = TestClient(app)
base = dict(purchase_count=2,purchase_value='1000',sales_count=1,revenue='600',cost='400',inventory_value='600',low_stock=1)
def test_business():
    r=client.post('/reports/business',json=base)
    assert r.status_code==200 and r.json()['gross_profit']=='200.00'
def test_zero_revenue():
    assert client.post('/reports/business',json={**base,'revenue':0}).json()['gross_margin_pct'] is None
def test_negative_count():
    assert client.post('/reports/business',json={**base,'sales_count':-1}).status_code==422
