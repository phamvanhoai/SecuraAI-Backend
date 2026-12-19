# Policy code format for new policies

Create Policy Draft accepts only ISP-001 through ISP-999: ISP-, then exactly three ASCII digits, excluding 000. The complete code is seven characters. Outer whitespace is trimmed and lowercase letters uppercased before validation. Invalid requests return 422; the existing unique code constraint and 409 conflict response remain in effect. The input keeps invalid text visible for correction instead of silently truncating a pasted value into a valid code.

Existing codes are not renamed. Response schemas continue accepting historical policy codes; Edit Draft does not accept code changes. New versions retain their parent policy code. Version numbering is unchanged. This is validation only, with no database migration and no automatic number allocation. The namespace has 999 codes; expanding its format requires a deliberate future contract change.
