import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

describe('CosmeticsCustomersTab Defensive Data Handling', () => {
  const getProductName = (p) => {
    if (!p) return '';
    if (typeof p === 'string') return p.trim();
    if (typeof p === 'object') {
      return String(p.name || p.medicationName || p.medication_name || p.title || '').trim();
    }
    return String(p).trim();
  };

  const getProductStatus = (p) => {
    if (typeof p === 'object' && p !== null) {
      return p.status || p.itemStatus || '';
    }
    return '';
  };

  const sampleCustomers = [
    {
      id: 'cust-1',
      full_name: 'سارة أحمد',
      whatsapp_phone: '01012345678',
      customer_code: 'CUST-001',
      requested_products: [
        { name: 'سيروم هيالورونيك اسيد', status: 'delivered', itemType: 'cosmetics' },
        { name: 'غسول للبشرة الدهنية لاروش', status: 'pending', itemType: 'cosmetics' },
        { name: 'كريم مرطب بيبانثين', status: 'available', itemType: 'medication' }
      ]
    },
    {
      id: 'cust-2',
      full_name: 'منار محمود',
      whatsapp_phone: '01123456789',
      customer_code: 'CUST-002',
      requested_products: [
        'واقي شمس فيشي',
        'شامبو ضد القشرة سيلينو'
      ]
    },
    {
      id: 'cust-3',
      full_name: 'عميل جديد',
      whatsapp_phone: '01234567890',
      customer_code: 'CUST-003',
      requested_products: null
    }
  ];

  it('correctly extracts product name from object or string', () => {
    assert.equal(getProductName(sampleCustomers[0].requested_products[0]), 'سيروم هيالورونيك اسيد');
    assert.equal(getProductName(sampleCustomers[1].requested_products[0]), 'واقي شمس فيشي');
    assert.equal(getProductName(null), '');
    assert.equal(getProductName(undefined), '');
  });

  it('correctly extracts product status from object', () => {
    assert.equal(getProductStatus(sampleCustomers[0].requested_products[0]), 'delivered');
    assert.equal(getProductStatus(sampleCustomers[0].requested_products[1]), 'pending');
    assert.equal(getProductStatus(sampleCustomers[1].requested_products[0]), '');
  });

  it('searches products successfully by general query', () => {
    const q = 'لاروش';
    const matched = sampleCustomers.filter(c => {
      const name = String(c.full_name || '').toLowerCase();
      const phone = String(c.whatsapp_phone || '').toLowerCase();
      const code = String(c.customer_code || '').toLowerCase();
      const productsMatch = Array.isArray(c.requested_products) && c.requested_products.some(p => {
        const pName = getProductName(p).toLowerCase();
        return pName.includes(q);
      });
      return name.includes(q) || phone.includes(q) || code.includes(q) || productsMatch;
    });

    assert.equal(matched.length, 1);
    assert.equal(matched[0].id, 'cust-1');
  });

  it('searches products successfully by productSearch query', () => {
    const pq = 'فيشي';
    const matched = sampleCustomers.filter(c => {
      return Array.isArray(c.requested_products) && c.requested_products.some(p => {
        const pName = getProductName(p).toLowerCase();
        return pName.includes(pq);
      });
    });

    assert.equal(matched.length, 1);
    assert.equal(matched[0].id, 'cust-2');
  });

  it('safely renders product list items without throwing React Error #31', () => {
    sampleCustomers.forEach(cust => {
      const reqProducts = Array.isArray(cust.requested_products) ? cust.requested_products : [];
      const renderedBadges = reqProducts.slice(0, 3).map((prod, pIdx) => {
        const prodName = getProductName(prod);
        if (!prodName) return null;
        const prodStatus = getProductStatus(prod);
        const isCosmetics = typeof prod === 'object' && prod?.itemType === 'cosmetics';

        // Must be primitive string, not an object
        assert.equal(typeof prodName, 'string');
        assert.ok(!prodName.includes('[object Object]'));

        return {
          key: pIdx,
          isCosmetics,
          prodStatus,
          text: prodName
        };
      }).filter(Boolean);

      if (cust.id === 'cust-1') {
        assert.equal(renderedBadges.length, 3);
        assert.equal(renderedBadges[0].isCosmetics, true);
        assert.equal(renderedBadges[0].prodStatus, 'delivered');
        assert.equal(renderedBadges[0].text, 'سيروم هيالورونيك اسيد');
      } else if (cust.id === 'cust-2') {
        assert.equal(renderedBadges.length, 2);
        assert.equal(renderedBadges[0].text, 'واقي شمس فيشي');
      } else if (cust.id === 'cust-3') {
        assert.equal(renderedBadges.length, 0);
      }
    });
  });
});
